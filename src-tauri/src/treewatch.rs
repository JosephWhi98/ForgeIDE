// Project-wide watching of source and project files, so language servers hear about edits made outside the
// editor (Claude in the terminal, Unity, git). Without this a server keeps its startup copy of every unopened
// file and reports "does not exist in the current context" for code that does exist.
// Changes are classified against the set of files seen so far: new path -> created (1), known -> changed (2),
// known and gone -> deleted (3). Event kinds from the OS are not trusted for this (FSEvents coalesces them).
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{Manager, WebviewWindow};

const EXTS: &[&str] = &["cs", "csproj", "sln", "slnx", "props", "targets", "c", "cc", "cpp", "cxx", "h", "hh", "hpp", "hxx"];
const SKIP: &[&str] = &[".git", "node_modules", "obj", "bin", "Library", "Temp", "Logs", ".vs", ".idea"];

// One watcher per window (keyed by window label).
fn current() -> &'static Mutex<HashMap<String, RecommendedWatcher>> { static C: OnceLock<Mutex<HashMap<String, RecommendedWatcher>>> = OnceLock::new(); C.get_or_init(Default::default) }
/// Dropping a watcher ends its thread.
pub fn stop(label: &str) { current().lock().unwrap().remove(label); }

fn tracked(p: &Path) -> bool { p.extension().and_then(|e| e.to_str()).map_or(false, |e| EXTS.iter().any(|x| x.eq_ignore_ascii_case(e))) }
fn skipped(root: &Path, p: &Path) -> bool {
    p.strip_prefix(root).map_or(true, |rel| rel.components().any(|c| SKIP.iter().any(|s| c.as_os_str() == *s)))
}
fn scan(dir: &Path, out: &mut HashSet<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() { if !SKIP.iter().any(|s| e.file_name() == *s) { scan(&p, out); } }
        else if ft.is_file() && tracked(&p) { out.insert(p); }
    }
}

/// Starts watching `root` (an empty string just stops). Replacing the watcher ends the previous one's thread.
#[tauri::command(async)]
pub fn fs_watch_tree(window: WebviewWindow, root: String) {
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    stop(&label);
    if root.is_empty() { return; }
    let root = PathBuf::from(&root);
    let mut known = HashSet::new();
    scan(&root, &mut known);
    let (tx, rx) = channel::<notify::Result<notify::Event>>();
    let Ok(mut w) = notify::recommended_watcher(tx) else { return };
    if w.watch(&root, RecursiveMode::Recursive).is_err() { return; }
    current().lock().unwrap().insert(label.clone(), w);
    std::thread::spawn(move || {
        let mut pending: HashSet<PathBuf> = HashSet::new();
        loop {
            // Collect a burst of events, then report once things are quiet for a moment.
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(ev)) => { pending.extend(ev.paths.into_iter().filter(|p| !skipped(&root, p))); continue; }
                Ok(Err(_)) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
            if pending.is_empty() { continue; }
            let mut changes: BTreeMap<PathBuf, u8> = BTreeMap::new();
            for p in pending.drain() {
                if p.is_dir() {
                    // A folder appeared (created, moved in, restored): everything in it is new.
                    let mut found = HashSet::new();
                    scan(&p, &mut found);
                    for f in found { if known.insert(f.clone()) { changes.insert(f, 1); } }
                } else if p.is_file() {
                    if tracked(&p) { let t = if known.insert(p.clone()) { 1 } else { 2 }; changes.entry(p).or_insert(t); }
                } else {
                    // Gone: a file, or a folder whose known files all went with it.
                    let gone: Vec<PathBuf> = known.iter().filter(|k| *k == &p || k.starts_with(&p)).cloned().collect();
                    for g in gone { known.remove(&g); changes.insert(g, 3); }
                }
            }
            if changes.is_empty() { continue; }
            let list: Vec<_> = changes.into_iter().map(|(p, t)| json!({ "path": p.to_string_lossy(), "type": t })).collect();
            if !crate::windows::emit(&app, &label, "fs:treeChanged", json!([list])) { break; }
        }
    });
}
