// Optional Headroom support: Claude sessions can be started through `headroom wrap claude`, which routes them via
// Headroom's local context-optimization proxy. Mirrors src/main/headroom.ts.
use crate::util::{exec, home};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The headroom executable: the path from Settings, else PATH, else the usual install locations.
fn find(custom: Option<&str>) -> Option<String> {
    let c = custom.unwrap_or("").trim();
    if !c.is_empty() {
        let p = match c.strip_prefix("~/").or_else(|| c.strip_prefix("~\\")) { Some(rest) => home().join(rest), None => PathBuf::from(c) };
        return p.is_file().then(|| p.to_string_lossy().into_owned());
    }
    let names: &[&str] = if cfg!(windows) { &["headroom.exe", "headroom.cmd"] } else { &["headroom"] };
    let venv = if cfg!(windows) { "Scripts" } else { "bin" };
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var("PATH").unwrap_or_default()).collect();
    dirs.extend([home().join("headroom-env").join(venv), home().join(".headroom").join(venv), home().join(".local").join("bin")]);
    dirs.iter().flat_map(|d| names.iter().map(move |n| d.join(n))).find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
}

/// The line typed into the terminal to start Claude through Headroom; None when the path can't be quoted safely.
pub fn wrap(exe: &str, claude_args: &str) -> Option<String> {
    if !Path::new(exe).is_file() || exe.contains(['"', '`', '$', '\r', '\n']) { return None; }
    Some(format!("{}\"{exe}\" wrap claude{claude_args}", if cfg!(windows) { "& " } else { "" }))
}

#[tauri::command(async)]
pub fn headroom_find(custom: Option<String>) -> Option<String> { find(custom.as_deref()) }

/// Local dashboard address in `headroom dashboard --no-open` output.
fn dashboard_url(out: &str) -> Option<String> {
    out.split_whitespace().find(|w| w.starts_with("http://127.0.0.1") || w.starts_with("http://localhost")).map(String::from)
}

/// `headroom dashboard --no-open` prints the URL of the proxy that is actually running (the port can differ per session).
#[tauri::command(async)]
pub fn headroom_dashboard(custom: Option<String>) -> Value {
    let fail = |e: String| json!({ "ok": false, "error": e });
    let Some(exe) = find(custom.as_deref()) else { return fail("Headroom was not found. Install it, or set its path in Settings > Claude.".into()) };
    let o = if cfg!(windows) && exe.ends_with(".cmd") { exec("cmd", &["/C", &exe, "dashboard", "--no-open"], &home(), &[], Duration::from_secs(15)) }
        else { exec(&exe, &["dashboard", "--no-open"], &home(), &[], Duration::from_secs(15)) };
    let out = format!("{}\n{}", o.stdout, o.stderr);
    let Some(url) = dashboard_url(&out) else {
        return fail(if o.ok { "Headroom did not report a dashboard address.".into() } else { format!("Headroom: {}", o.stderr.trim()) });
    };
    if out.to_lowercase().contains("no proxy responding") { return fail("The Headroom proxy is not running. Start Claude with Headroom turned on first.".into()); }
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    match r { Ok(_) => json!({ "ok": true }), Err(e) => fail(format!("Could not open the browser: {e}")) }
}
