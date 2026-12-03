// Forge (Tauri shell). The UI is the same web front end as the Electron build; this is its native backend.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clip;
mod debug;
#[cfg(target_os = "macos")]
mod dock;
mod fsx;
mod git;
mod headroom;
mod popout;
mod rpc;
mod search;
mod solution;
mod tasks;
mod term;
mod tests;
mod treewatch;
mod update;
mod usage;
mod util;
mod windows;

use tauri::{AppHandle, Manager, RunEvent, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[tauri::command(async)]
fn dialog_open_folder(app: AppHandle) -> Option<String> {
    app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}
#[tauri::command]
fn win_set_title(window: WebviewWindow, title: String) { let _ = window.set_title(&title); }
/// Settings > Appearance > Window opacity / Blur behind window. The window is created transparent and the page paints its
/// own (possibly see-through) backgrounds; this adds the blur material behind them and matches its light/dark look to the theme.
#[tauri::command]
fn win_set_look(window: WebviewWindow, opacity: f64, blur: bool, dark: bool) {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let _ = window.set_theme(Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light }));
    if opacity < 100.0 && blur {
        #[cfg(target_os = "macos")]
        let fx = Effect::UnderWindowBackground;
        #[cfg(not(target_os = "macos"))]
        let fx = Effect::Acrylic;
        let _ = window.set_effects(EffectsBuilder::new().effect(fx).state(EffectState::Active).build());
    } else {
        let _ = window.set_effects(Option::<tauri::utils::config::WindowEffectsConfig>::None);
    }
}
#[tauri::command]
fn win_is_fullscreen(window: WebviewWindow) -> bool { window.is_fullscreen().unwrap_or(false) }
/// Dev aid: IDE_EVAL=<js> runs in the page after startup; the result is printed and the app quits.
#[tauri::command]
fn dev_result(app: AppHandle, r: String) { println!("IDE_EVAL_RESULT {r}"); app.exit(0); }
/// Dev aids for testing pop-out windows (only with IDE_EVAL): run code in another window, print a note from it, and
/// close a window the way its close button does.
#[tauri::command]
fn dev_eval(app: AppHandle, label: String, code: String) -> bool {
    std::env::var("IDE_EVAL").is_ok() && app.get_webview_window(&label).is_some_and(|w| w.eval(&code).is_ok())
}
#[tauri::command]
fn dev_note(r: String) { if std::env::var("IDE_EVAL").is_ok() { println!("IDE_EVAL_NOTE {r}"); } }
#[tauri::command]
fn dev_close(app: AppHandle, label: String) { if std::env::var("IDE_EVAL").is_ok() { if let Some(w) = app.get_webview_window(&label) { let _ = w.close(); } } }

/// An app launched from Finder gets a minimal PATH; take the login shell's so dotnet, git, clangd, lldb and claude are found.
#[cfg(target_os = "macos")]
fn adopt_login_path() {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let o = util::exec(&shell, &["-ilc", "printf '__P__%s__P__' \"$PATH\""], std::path::Path::new("/"), &[], std::time::Duration::from_secs(4));
    match o.stdout.split("__P__").nth(1).filter(|p| !p.is_empty()) {
        Some(p) => std::env::set_var("PATH", p),
        None => std::env::set_var("PATH", format!("{}:/opt/homebrew/bin:/usr/local/bin", std::env::var("PATH").unwrap_or_default())),
    }
}
#[cfg(not(target_os = "macos"))]
fn adopt_login_path() {}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 3 && args[1] == "--statusline-hook" { usage::run_hook(&args[2]); return; }
    for a in args.iter().skip(1).filter(|a| !a.starts_with('-')) {
        if let Some(p) = util::canon(a) { windows::queue_launch(p); }
    }
    if std::env::var("TERM_PROGRAM").is_err() || !cfg!(debug_assertions) { adopt_login_path(); }

    let mut builder = tauri::Builder::default();
    // One Forge process: a second launch (e.g. Unity opening a script) passes its paths here and quits; they go to the
    // window that has the project (see windows.rs). Skipped for dev/test runs with their own profile.
    if std::env::var("IDE_EVAL").is_err() && std::env::var("IDE_USER_DATA").is_err() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let cwd = std::path::PathBuf::from(cwd);
            let mut any = false;
            for a in argv.iter().skip(1).filter(|a| !a.starts_with('-')) {
                if let Some(p) = util::canon(cwd.join(a)) { windows::open_external(app, &p); any = true; }
            }
            if !any { windows::focus_front(app); }
        }));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        // Only the first window's place is remembered; further windows open beside the one that made them.
        .plugin(tauri_plugin_window_state::Builder::default().with_filter(|label| label == "main").build())
        .invoke_handler(tauri::generate_handler![
            windows::instance_set_project, windows::instance_open_elsewhere, windows::instance_new_window, windows::launch_paths,
            dialog_open_folder, win_set_title, win_set_look, win_is_fullscreen, dev_result, dev_eval, dev_note, dev_close,
            fsx::fs_read_dir, fsx::fs_read_file, fsx::fs_write_file, fsx::fs_create_file, fsx::fs_mkdir, fsx::fs_rename, fsx::fs_trash,
            fsx::fs_exists, fsx::fs_reveal, fsx::fs_watch, fsx::fs_unwatch, treewatch::fs_watch_tree, fsx::state_get, fsx::state_set,
            term::term_create, term::term_write, term::term_resize, term::term_kill, term::term_attach, clip::clip_paths,
            popout::popout_open, popout::popout_init, popout::popout_send, popout::popout_close, popout::popout_focus, popout::popout_close_owned,
            rpc::rpc_start, rpc::rpc_send, rpc::rpc_stop, rpc::rpc_stop_kind, rpc::dap_check,
            search::search_run, tasks::task_detect, tasks::task_run, tasks::task_kill,
            solution::solution_load, solution::solution_project,
            tests::tests_projects, tests::tests_list, tests::tests_run, usage::usage_get, headroom::headroom_find, headroom::headroom_dashboard,
            debug::debug_find_dll, debug::debug_find_exe, debug::debug_unity_info,
            git::git_status, git::git_diff_lines, git::git_show, git::git_diff_staged, git::git_stage, git::git_unstage, git::git_discard, git::git_commit,
            git::git_branches, git::git_checkout, git::git_fetch, git::git_pull, git::git_push, git::git_log, git::git_init, git::git_clone,
            update::update_check, update::update_install, update::update_status, update::update_apply, update::update_open_page
        ])
        .setup(|app| {
            fsx::start_watcher(app.handle().clone());
            update::cleanup();
            #[cfg(target_os = "macos")]
            dock::install(app.handle());
            if let Ok(code) = std::env::var("IDE_EVAL") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(std::env::var("IDE_START_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(5000)));
                    if let Some(w) = handle.get_webview_window("main") {
                        let js = format!("(async()=>{{let r;try{{r=await ({code})}}catch(e){{r='ERROR '+(e&&e.stack||e)}}window.__TAURI__.core.invoke('dev_result',{{r:String(r)}})}})()");
                        let _ = w.eval(&js);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(windows::on_event)
        .build(tauri::generate_context!())
        .expect("failed to start Forge");
    app.run(|_app, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = &event {
            for p in urls.iter().filter_map(|u| u.to_file_path().ok()) { windows::open_external(_app, &p.to_string_lossy()); }
        }
        if let RunEvent::Exit = event { term::kill_all(); rpc::kill_all(); tasks::kill_all(); }
    });
}
