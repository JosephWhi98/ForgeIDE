// Find in Files.
use regex::RegexBuilder;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::Mutex;

const SKIP: &[&str] = &[".git", "node_modules", "bin", "obj", "out", "dist", ".vs", ".idea", ".vscode", "Pods"];
const MAX_RESULTS: usize = 2000;
const MAX_FILE: u64 = 1024 * 1024;
// Latest search per window (keyed by window label).
static CURRENT: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);
fn latest(label: &str, bump: bool) -> u64 {
    let mut c = CURRENT.lock().unwrap();
    let n = c.get_or_insert_with(HashMap::new).entry(label.to_string()).or_insert(0);
    if bump { *n += 1; }
    *n
}
pub fn forget(label: &str) { if let Some(c) = CURRENT.lock().unwrap().as_mut() { c.remove(label); } }

#[tauri::command(async)]
pub fn search_run(window: tauri::WebviewWindow, root: String, query: String, case_sensitive: bool, regex: bool) -> Value {
    let label = window.label().to_string();
    let token = latest(&label, true); // a newer search in the same window cancels this one
    let src = if regex { query.clone() } else { regex::escape(&query) };
    let re = match RegexBuilder::new(&src).case_insensitive(!case_sensitive).build() {
        Ok(r) => r,
        Err(e) => return json!({ "error": e.to_string(), "hits": [], "truncated": false, "files": 0 }),
    };
    if query.is_empty() { return json!({ "hits": [], "truncated": false, "files": 0 }); }
    let live = || latest(&label, false) == token;
    let rootp = Path::new(&root);
    let mut hits: Vec<Value> = Vec::new();
    let mut files = 0u32;
    let mut stack: Vec<PathBuf> = vec![rootp.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if !live() || hits.len() >= MAX_RESULTS { break; }
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            let full = e.path();
            if ft.is_dir() { if !SKIP.contains(&name.as_str()) { stack.push(full); } continue; }
            if !ft.is_file() { continue; }
            if e.metadata().map(|m| m.len() > MAX_FILE).unwrap_or(true) { continue; }
            let Ok(buf) = std::fs::read(&full) else { continue };
            if buf[..buf.len().min(8000)].contains(&0) { continue; } // binary
            files += 1;
            let text = String::from_utf8_lossy(&buf);
            for (i, line) in text.split('\n').enumerate() {
                if hits.len() >= MAX_RESULTS { break; }
                let line = line.strip_suffix('\r').unwrap_or(line);
                if let Some(m) = re.find(line) {
                    let col = line[..m.start()].encode_utf16().count() + 1; // editor columns are UTF-16 units
                    let shown: String = line.trim().chars().take(200).collect();
                    hits.push(json!({ "path": full.to_string_lossy(), "rel": full.strip_prefix(rootp).unwrap_or(&full).to_string_lossy(), "line": i + 1, "col": col, "text": shown }));
                }
            }
            if !live() || hits.len() >= MAX_RESULTS { break; }
        }
    }
    let truncated = hits.len() >= MAX_RESULTS;
    json!({ "hits": if live() { hits } else { vec![] }, "truncated": truncated, "files": files, "cancelled": !live() })
}
