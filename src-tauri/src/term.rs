// Integrated terminals (pty). Output is streamed to the UI as UTF-8 text.
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{Manager, WebviewWindow};

// `owner` is the project window (the terminal ends with it); `target` is where output goes, which differs while the
// terminal is shown in a pop-out window. The last KEEP bytes of output are kept so a window that takes the terminal
// over can show what is already on screen; `end` counts every byte sent so far, so it can skip what it already has.
struct Term {
    owner: String, target: String, recent: VecDeque<String>, recent_len: usize, end: u64,
    /// None once the shell has exited on Windows (see term_create).
    master: Option<Box<dyn MasterPty + Send>>, writer: Box<dyn Write + Send>, killer: Box<dyn ChildKiller + Send + Sync>,
}
const KEEP: usize = 256 * 1024;
fn terms() -> &'static Mutex<HashMap<u32, Term>> { static T: OnceLock<Mutex<HashMap<u32, Term>>> = OnceLock::new(); T.get_or_init(Default::default) }
static NEXT: AtomicU32 = AtomicU32::new(1);

#[tauri::command(async)]
pub fn term_create(window: WebviewWindow, cwd: String, command: Option<String>, headroom: Option<String>) -> Result<u32, String> {
    let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let mut cmd = if cfg!(windows) { CommandBuilder::new("powershell.exe") } else {
        let mut c = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into())); c.arg("-l"); c
    };
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    if let Some(c) = command {
        let line = crate::usage::claude_command(&c, headroom.as_deref());
        let _ = writer.write_all(format!("{}{}", line, if cfg!(windows) { "\r" } else { "\n" }).as_bytes());
    }
    let label = window.label().to_string();
    terms().lock().unwrap().insert(id, Term {
        owner: label.clone(), target: label, recent: VecDeque::new(), recent_len: 0, end: 0,
        master: Some(pair.master), writer, killer: child.clone_killer(),
    });
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    // Windows: the pseudo console keeps the output pipe open after the shell has exited, so the read loop below would
    // never end and the terminal would stay open, dead. Closing the console (dropping `master`) once the shell is gone
    // ends the loop. It is dropped outside the lock: closing can wait for the last output to be read.
    #[cfg(windows)]
    std::thread::spawn(move || {
        let _ = child.wait();
        let master = terms().lock().unwrap().get_mut(&id).and_then(|t| t.master.take());
        drop(master);
    });
    std::thread::spawn(move || {
        let mut buf = [0u8; 16384];
        let mut pending: Vec<u8> = Vec::new(); // bytes of a UTF-8 sequence split across reads
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) => if e.error_len().is_none() { e.valid_up_to() } else { pending.len() },
                    };
                    if valid > 0 {
                        let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
                        pending.drain(..valid);
                        // Record and pick the destination under the lock, so a window taking the terminal over
                        // (term_attach) gets each chunk exactly once: in its replay or as an event, never both.
                        let (to, end) = {
                            let mut m = terms().lock().unwrap();
                            match m.get_mut(&id) {
                                Some(t) => {
                                    t.end += text.len() as u64;
                                    t.recent_len += text.len();
                                    t.recent.push_back(text.clone());
                                    while t.recent_len > KEEP && t.recent.len() > 1 { t.recent_len -= t.recent.pop_front().map_or(0, |c| c.len()); }
                                    (t.target.clone(), t.end)
                                }
                                None => (label.clone(), 0),
                            }
                        };
                        crate::windows::emit(&app, &to, "term:data", json!([id, text, end]));
                    }
                }
            }
        }
        #[cfg(not(windows))]
        let _ = child.wait();
        let target = terms().lock().unwrap().remove(&id).map(|t| t.target);
        crate::windows::emit(&app, &label, "term:exit", json!([id]));
        if let Some(t) = target.filter(|t| *t != label) { crate::windows::emit(&app, &t, "term:exit", json!([id])); }
    });
    Ok(id)
}
/// The calling window takes over a terminal's output: returns the recent output to show first, and the byte count it
/// ends at (later "term:data" events at or below it are already included).
#[tauri::command]
pub fn term_attach(window: WebviewWindow, id: u32) -> Option<serde_json::Value> {
    let mut m = terms().lock().unwrap();
    let t = m.get_mut(&id)?;
    t.target = window.label().to_string();
    Some(json!({ "text": t.recent.iter().map(String::as_str).collect::<String>(), "end": t.end }))
}
/// A pop-out closed: its terminals send to `to` again.
pub fn retarget(from: &str, to: &str) { for t in terms().lock().unwrap().values_mut() { if t.target == from { t.target = to.to_string(); } } }
#[tauri::command]
pub fn term_write(id: u32, data: String) { if let Some(t) = terms().lock().unwrap().get_mut(&id) { let _ = t.writer.write_all(data.as_bytes()); let _ = t.writer.flush(); } }
#[tauri::command]
pub fn term_resize(id: u32, cols: u16, rows: u16) {
    if let Some(m) = terms().lock().unwrap().get(&id).and_then(|t| t.master.as_ref()) { let _ = m.resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }); }
}
#[tauri::command]
pub fn term_kill(id: u32) { if let Some(t) = terms().lock().unwrap().get_mut(&id) { let _ = t.killer.kill(); } }
/// A window closed: end its terminals.
pub fn kill_owned(label: &str) { for t in terms().lock().unwrap().values_mut() { if t.owner == label { let _ = t.killer.kill(); } } }
pub fn kill_all() { for t in terms().lock().unwrap().values_mut() { let _ = t.killer.kill(); } }
