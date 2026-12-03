// Pop-out windows: a terminal or a file from a project window shown in its own OS window, e.g. on another monitor.
// The project window (the "owner") keeps the real state; a pop-out is a thin page (popout.html) that it talks to through
// messages relayed here. Terminal output is redirected to the pop-out (term.rs). A pop-out closes with its owner; when
// the user closes one, it first sends its final state to the owner (unsaved edits), then the owner gets "popout:closed".
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WindowEvent};

struct Pop { owner: String, init: Value, closing: bool }
fn pops() -> &'static Mutex<HashMap<String, Pop>> { static P: OnceLock<Mutex<HashMap<String, Pop>>> = OnceLock::new(); P.get_or_init(Default::default) }
static NEXT: AtomicU32 = AtomicU32::new(1);

pub fn is_popout(label: &str) -> bool { label.starts_with("pop") }

/// Opens a pop-out for the calling window. `init` is handed to the page when it asks (popout_init).
#[tauri::command(async)]
pub fn popout_open(app: AppHandle, window: WebviewWindow, init: Value, title: String, width: f64, height: f64, dark: bool) -> Result<String, String> {
    let label = format!("pop{}", NEXT.fetch_add(1, Ordering::SeqCst));
    pops().lock().unwrap().insert(label.clone(), Pop { owner: window.label().to_string(), init, closing: false });
    let mut b = tauri::WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("popout.html".into()))
        .title(&title)
        .inner_size(width.max(320.0), height.max(200.0))
        .min_inner_size(320.0, 200.0)
        .theme(Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light }))
        .zoom_hotkeys_enabled(false);
    // A step down and right of the owner, so it is obvious where it came from; the user then drags it anywhere.
    if let (Ok(pos), Ok(scale)) = (window.outer_position(), window.scale_factor()) {
        let p = pos.to_logical::<f64>(scale);
        b = b.position(p.x + 80.0, p.y + 80.0);
    }
    if let Err(e) = b.build() {
        pops().lock().unwrap().remove(&label);
        return Err(e.to_string());
    }
    Ok(label)
}
/// The pop-out page asks who it belongs to and what to show.
#[tauri::command]
pub fn popout_init(window: WebviewWindow) -> Value {
    match pops().lock().unwrap().get(window.label()) {
        Some(p) => json!({ "owner": p.owner, "init": p.init }),
        None => Value::Null,
    }
}
/// Relays a message between a pop-out and its owner (either direction).
#[tauri::command]
pub fn popout_send(app: AppHandle, window: WebviewWindow, to: String, msg: Value) -> bool {
    crate::windows::emit(&app, &to, "popout:msg", json!([window.label(), msg]))
}
/// The pop-out has saved its state (after "popout:flush") or has nothing more to show: close it now.
#[tauri::command]
pub fn popout_close(window: WebviewWindow) { let _ = window.destroy(); }
#[tauri::command]
pub fn popout_focus(app: AppHandle, label: String) {
    if let Some(w) = app.get_webview_window(&label) { let _ = w.unminimize(); let _ = w.set_focus(); }
}
/// The owner switches project: close its pop-outs without handing anything back.
#[tauri::command]
pub fn popout_close_owned(app: AppHandle, window: WebviewWindow) { close_owned(&app, window.label()); }

fn close_owned(app: &AppHandle, owner: &str) {
    let labels: Vec<String> = {
        let mut p = pops().lock().unwrap();
        let l: Vec<String> = p.iter().filter(|(_, v)| v.owner == owner).map(|(k, _)| k.clone()).collect();
        for k in &l { p.remove(k); }
        l
    };
    for l in &labels { crate::term::retarget(l, owner); }
    for l in labels { if let Some(w) = app.get_webview_window(&l) { let _ = w.destroy(); } }
}

pub fn on_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label();
    match event {
        // Closing a pop-out: let the page send its final state to the owner first, but never hang on it.
        WindowEvent::CloseRequested { api, .. } if is_popout(label) => {
            let first = match pops().lock().unwrap().get_mut(label) { Some(p) if !p.closing => { p.closing = true; true } _ => false };
            if !first { return; }
            api.prevent_close();
            let app = window.app_handle().clone();
            crate::windows::emit(&app, label, "popout:flush", json!([]));
            let l = label.to_string();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                if let Some(w) = app.get_webview_window(&l) { let _ = w.destroy(); }
            });
        }
        WindowEvent::Destroyed => {
            let app = window.app_handle();
            if is_popout(label) {
                if let Some(p) = pops().lock().unwrap().remove(label) {
                    crate::term::retarget(label, &p.owner);
                    crate::windows::emit(app, &p.owner, "popout:closed", json!([label]));
                }
            } else {
                close_owned(app, label);
            }
        }
        _ => {}
    }
}
