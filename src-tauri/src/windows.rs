// Several Forge windows, one project each, all in this one process (so macOS shows a single Dock icon with the
// windows stacked under it). This keeps track of which window has which project, hands paths opened from outside
// to the right window, and makes new windows. Everything a window starts (terminals, language servers, tasks,
// watchers) is tagged with the window's label, sends its events only to that window, and ends when it closes.
use serde_json::json;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

#[derive(Default)]
struct Win {
    root: Option<String>,
    /// The page has asked for its launch paths; until then they queue.
    ready: bool,
    queued: Vec<String>,
    fullscreen: bool,
}
#[derive(Default)]
struct All { wins: HashMap<String, Win>, front: String }
fn all() -> &'static Mutex<All> { static A: OnceLock<Mutex<All>> = OnceLock::new(); A.get_or_init(Default::default) }
static NEXT: AtomicU32 = AtomicU32::new(2);

fn real(p: &str) -> String { crate::util::canon(p).unwrap_or_else(|| p.to_string()) }

/// Sends an event to one window's page.
pub fn emit(app: &AppHandle, label: &str, event: &str, payload: serde_json::Value) -> bool { app.emit_to(label, event, payload).is_ok() }

fn focus(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) { let _ = w.unminimize(); let _ = w.set_focus(); }
}
/// The window whose project is `path` or contains it (the deepest one wins).
fn owner(a: &All, path: &str, except: Option<&str>) -> Option<String> {
    a.wins.iter().filter(|(l, _)| Some(l.as_str()) != except)
        .filter_map(|(l, w)| w.root.as_deref().filter(|r| Path::new(path).starts_with(r)).map(|r| (l, r.len())))
        .max_by_key(|(_, n)| *n).map(|(l, _)| l.clone())
}
/// Hands a path to a window's page (or queues it until the page is up) and brings that window forward.
fn deliver(app: &AppHandle, label: &str, path: String) {
    {
        let mut a = all().lock().unwrap();
        let w = a.wins.entry(label.to_string()).or_default();
        if !w.ready { w.queued.push(path); return; }
    }
    emit(app, label, "open:path", json!([path]));
    focus(app, label);
}

/// Paths given on the command line at startup: for the first window.
pub fn queue_launch(path: String) { all().lock().unwrap().wins.entry("main".into()).or_default().queued.push(path); }

fn front(app: &AppHandle) -> Option<String> {
    let f = all().lock().unwrap().front.clone();
    if app.get_webview_window(&f).is_some() { return Some(f); }
    app.webview_windows().keys().find(|l| !crate::popout::is_popout(l)).cloned()
}
/// Something opened from outside (a second launch, Finder "Open With", the Dock icon): it goes to the window whose
/// project contains it. Otherwise the frontmost window gets it, and its page opens it in a new window if it already
/// has a project.
pub fn open_external(app: &AppHandle, path: &str) {
    let path = real(path);
    let owned = owner(&all().lock().unwrap(), &path, None);
    let to = owned.or_else(|| front(app));
    if let Some(label) = to { deliver(app, &label, path); }
}
pub fn focus_front(app: &AppHandle) { if let Some(l) = front(app) { focus(app, &l); } }

#[tauri::command]
pub fn launch_paths(window: WebviewWindow) -> Vec<String> {
    let mut a = all().lock().unwrap();
    let w = a.wins.entry(window.label().to_string()).or_default();
    w.ready = true;
    std::mem::take(&mut w.queued)
}
#[tauri::command]
pub fn instance_set_project(window: WebviewWindow, root: Option<String>) {
    all().lock().unwrap().wins.entry(window.label().to_string()).or_default().root = root.filter(|r| !r.is_empty()).map(|r| real(&r));
}
/// Is `path` (a project folder, or a file inside one) open in another window? With `focus`, that window shows it.
#[tauri::command]
pub fn instance_open_elsewhere(app: AppHandle, window: WebviewWindow, path: String, focus: bool) -> bool {
    let path = real(&path);
    let Some(label) = owner(&all().lock().unwrap(), &path, Some(window.label())) else { return false };
    if focus { deliver(&app, &label, path); }
    true
}
/// Opens another window, on `path` (folder, solution or file) or on the start screen. It copies the first window's
/// settings from tauri.conf.json and sits a step down and right of the window that asked.
#[tauri::command(async)]
pub fn instance_new_window(app: AppHandle, window: WebviewWindow, path: Option<String>) {
    let _ = window;
    new_window(&app, path);
}
/// The new window sits beside the frontmost one. Not to be called on the main thread.
pub fn new_window(app: &AppHandle, path: Option<String>) {
    let near = front(app).and_then(|l| app.get_webview_window(&l));
    let Some(mut cfg) = app.config().app.windows.first().cloned() else { return };
    let label = format!("w{}", NEXT.fetch_add(1, Ordering::SeqCst));
    cfg.label = label.clone();
    {
        let mut a = all().lock().unwrap();
        let w = a.wins.entry(label).or_default();
        if let Some(p) = path.filter(|p| !p.is_empty()).map(|p| real(&p)) {
            if Path::new(&p).is_dir() { w.root = Some(p.clone()); } // known at once, so a second request finds this window
            w.queued.push(p);
        }
    }
    if let Some((window, Ok(pos), Ok(size))) = near.map(|w| { let (p, s) = (w.outer_position(), w.inner_size()); (w, p, s) }) {
        let scale = window.scale_factor().unwrap_or(1.0);
        let (p, s) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        cfg.x = Some(p.x + 28.0); cfg.y = Some(p.y + 28.0);
        cfg.width = s.width; cfg.height = s.height; cfg.center = false;
    }
    let _ = tauri::WebviewWindowBuilder::from_config(app, &cfg).and_then(|b| b.build());
}

pub fn on_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label();
    crate::popout::on_event(window, event);
    // Pop-outs are not project windows: never "front" and no project state; only the file watch a file pop-out starts.
    if crate::popout::is_popout(label) {
        if matches!(event, WindowEvent::Destroyed) { crate::fsx::unwatch_owned(label); }
        return;
    }
    match event {
        WindowEvent::Focused(true) => all().lock().unwrap().front = label.to_string(),
        WindowEvent::Resized(_) => {
            let fs = window.is_fullscreen().unwrap_or(false);
            let changed = { let mut a = all().lock().unwrap(); let w = a.wins.entry(label.to_string()).or_default(); let c = w.fullscreen != fs; w.fullscreen = fs; c };
            if changed { emit(window.app_handle(), label, "win:fs", json!([fs])); }
        }
        WindowEvent::Destroyed => {
            all().lock().unwrap().wins.remove(label);
            crate::term::kill_owned(label); crate::rpc::kill_owned(label); crate::tasks::kill_owned(label);
            crate::treewatch::stop(label); crate::fsx::unwatch_owned(label); crate::search::forget(label);
        }
        _ => {}
    }
}
