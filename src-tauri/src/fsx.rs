// Files: directory listing, read/write, explorer operations, per-file change watching, persisted session state.
use crate::util::{data_dir, mtime_ms};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry { name: String, path: String, is_dir: bool }

#[tauri::command(async)]
pub fn fs_read_dir(dir: String) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == ".git" || name == "node_modules" { continue; }
        // Follow symlinks so a linked folder still expands.
        let is_dir = std::fs::metadata(e.path()).map(|m| m.is_dir()).unwrap_or(false);
        out.push(Entry { path: e.path().to_string_lossy().into_owned(), name, is_dir });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}
#[tauri::command(async)]
pub fn fs_read_file(path: String) -> Result<String, String> {
    let b = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&b).into_owned())
}
#[tauri::command(async)]
pub fn fs_write_file(path: String, content: String) -> Result<(), String> { std::fs::write(&path, content).map_err(|e| e.to_string()) }

const EXISTS: &str = "A file or folder with that name already exists";
fn res(r: Result<(), String>) -> Option<String> { r.err() }
#[tauri::command(async)]
pub fn fs_create_file(path: String) -> Option<String> {
    res((|| { if Path::new(&path).exists() { return Err(EXISTS.to_string()); }
        std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map(|_| ()).map_err(|e| e.to_string()) })())
}
#[tauri::command(async)]
pub fn fs_mkdir(path: String) -> Option<String> {
    res((|| { if Path::new(&path).exists() { return Err(EXISTS.to_string()); } std::fs::create_dir_all(&path).map_err(|e| e.to_string()) })())
}
#[tauri::command(async)]
pub fn fs_rename(from: String, to: String) -> Option<String> {
    res((|| { if from != to && Path::new(&to).exists() { return Err(EXISTS.to_string()); } std::fs::rename(&from, &to).map_err(|e| e.to_string()) })())
}
#[tauri::command(async)]
pub fn fs_trash(path: String) -> Option<String> { trash::delete(&path).map_err(|e| e.to_string()).err() }
#[tauri::command(async)]
pub fn fs_exists(path: String) -> bool { Path::new(&path).exists() }
#[tauri::command(async)]
pub fn fs_reveal(path: String) {
    #[cfg(target_os = "macos")]
    { let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn(); }
    #[cfg(target_os = "windows")]
    { let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path)).spawn(); }
    #[cfg(all(unix, not(target_os = "macos")))]
    { let _ = std::process::Command::new("xdg-open").arg(Path::new(&path).parent().unwrap_or(Path::new("/"))).spawn(); }
}

// ----- watching open files (polling: only a handful of files are ever watched) -----
// Keyed by (window label, path).
fn watched() -> &'static Mutex<HashMap<(String, String), f64>> { static W: OnceLock<Mutex<HashMap<(String, String), f64>>> = OnceLock::new(); W.get_or_init(Default::default) }
#[tauri::command]
pub fn fs_watch(window: tauri::WebviewWindow, path: String) { let m = mtime_ms(Path::new(&path)); watched().lock().unwrap().entry((window.label().to_string(), path)).or_insert(m); }
#[tauri::command]
pub fn fs_unwatch(window: tauri::WebviewWindow, path: String) { watched().lock().unwrap().remove(&(window.label().to_string(), path)); }
pub fn unwatch_owned(label: &str) { watched().lock().unwrap().retain(|(l, _), _| l != label); }
pub fn start_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let limits = data_dir().join("claude-rate-limits.json");
        let mut limits_m = mtime_ms(&limits);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(400));
            let mut changed = Vec::new();
            {
                let mut w = watched().lock().unwrap();
                for ((l, p), m) in w.iter_mut() { let now = mtime_ms(Path::new(p)); if now != *m { *m = now; changed.push((l.clone(), p.clone())); } }
            }
            for (l, p) in changed { crate::windows::emit(&app, &l, "fs:changed", json!([p])); }
            let lm = mtime_ms(&limits);
            if lm != limits_m { limits_m = lm; let _ = app.emit("usage:changed", json!([])); }
        }
    });
}

// ----- session state: { window, session } in state.json; only `session` is used here -----
fn state_file() -> PathBuf { data_dir().join("state.json") }
// The file is read again on every call: other Forge windows (separate processes) write it too.
fn read_state() -> Value {
    std::fs::read_to_string(state_file()).ok().and_then(|s| serde_json::from_str(&s).ok()).filter(|v: &Value| v.is_object()).unwrap_or_else(|| json!({}))
}
#[tauri::command]
pub fn state_get() -> Value { read_state().get("session").cloned().unwrap_or_else(|| json!({})) }
#[tauri::command(async)]
pub fn state_set(patch: Map<String, Value>) {
    static WRITING: Mutex<()> = Mutex::new(());
    let _guard = WRITING.lock().unwrap();
    let mut s = read_state();
    let obj = s.as_object_mut().unwrap();
    let sess = obj.entry("session").or_insert_with(|| json!({}));
    if !sess.is_object() { *sess = json!({}); }
    for (k, v) in patch { sess.as_object_mut().unwrap().insert(k, v); }
    let _ = std::fs::create_dir_all(data_dir());
    let tmp = state_file().with_extension(format!("{}.tmp", std::process::id()));
    if std::fs::write(&tmp, s.to_string()).is_ok() { let _ = std::fs::rename(&tmp, state_file()); }
}
