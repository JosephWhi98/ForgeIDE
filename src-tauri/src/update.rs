// Updates from GitHub releases, the same scheme as CC-1. The newest release is compared with this build's version.
// "Update now" downloads the package for this system, checks it against the SHA-256 GitHub publishes for it and
// unpacks it to a staging folder. A small script (update.sh / update.cmd, beside this file) then waits for Forge to
// quit, swaps the installed copy for the staged one (putting the old one back if that fails) and starts it again.
// HTTP goes through the system's curl, so no TLS library is compiled in.
use crate::util::{data_dir, exec, now_ms, Out};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

const REPO: &str = "JosephWhi98/ForgeIDE";
const HOUR_MS: f64 = 3_600_000.0;

#[derive(Clone)]
struct Asset { url: String, size: u64, sha256: String }
#[derive(Clone)]
struct Release { latest: String, newer: bool, url: String, notes: String, asset: Option<Asset> }
/// phase: idle, download, verify, extract, ready, applying or error.
struct State { cache: Option<(f64, Release)>, phase: &'static str, version: String, error: String, size: u64, stage: Option<PathBuf> }
fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State { cache: None, phase: "idle", version: String::new(), error: String::new(), size: 0, stage: None }))
}

fn update_dir() -> PathBuf { data_dir().join("update") }
/// Leftovers from the previous update. Called once at startup; a second launch never gets that far (single instance).
pub fn cleanup() { if std::env::var("IDE_EVAL").is_err() { let _ = std::fs::remove_dir_all(update_dir()); } }

/// System programs by full path, so nothing of the same name in the current folder or on PATH is picked up.
#[cfg(windows)]
fn sys(tool: &str) -> String { format!("{}\\System32\\{tool}.exe", std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())) }
#[cfg(not(windows))]
fn sys(tool: &str) -> String { format!("/usr/bin/{tool}") }

/// Dev aid, debug builds only: FORGE_UPDATE_API=<url> replaces the GitHub address (file:// works), to try the updater
/// against a made-up release. Release builds only ever talk to GitHub over HTTPS.
fn test_source() -> Option<String> {
    if cfg!(debug_assertions) { std::env::var("FORGE_UPDATE_API").ok().filter(|u| !u.is_empty()) } else { None }
}
fn curl(current: &str, extra: &[&str], timeout_s: u64) -> Out {
    let agent = format!("Forge/{current}");
    let mut args = vec!["-sS", "-L", "--max-redirs", "5", "--connect-timeout", "10", "-A", agent.as_str()];
    if test_source().is_none() { args.extend(["--proto", "=https", "--proto-redir", "=https"]); }
    args.extend(extra);
    exec(&sys("curl"), &args, &std::env::temp_dir(), &[], Duration::from_secs(timeout_s))
}

fn semver(v: &str) -> [u64; 3] {
    let core = v.trim().trim_start_matches('v').split(['-', '+']).next().unwrap_or("");
    let mut out = [0; 3];
    for (i, p) in core.split('.').take(3).enumerate() { out[i] = p.parse().unwrap_or(0); }
    out
}
/// The end of the release file name for this system (scripts/release.sh names them).
fn asset_suffix() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) { Some("-mac-arm64.zip") }
    else if cfg!(all(target_os = "macos", target_arch = "x86_64")) { Some("-mac-x64.zip") }
    else if cfg!(all(windows, target_arch = "x86_64")) { Some("-win-x64.zip") }
    else { None }
}

fn fetch_release(current: &str) -> Result<Release, String> {
    // The list, not /latest, so that pre-releases count too.
    let url = test_source().unwrap_or_else(|| format!("https://api.github.com/repos/{REPO}/releases?per_page=10"));
    let o = curl(current, &["--max-time", "15", "-H", "Accept: application/vnd.github+json", &url], 20);
    let body: Value = serde_json::from_str(&o.stdout).map_err(|_| if o.ok { "GitHub sent an unexpected reply" } else { "could not reach GitHub" })?;
    let found = body.as_array().and_then(|list| list.iter().find(|r| r["draft"].as_bool() != Some(true) && r["tag_name"].is_string()));
    let Some(r) = found else {
        let msg = body["message"].as_str().unwrap_or("");
        return Err(if msg.is_empty() || msg == "Not Found" { "no releases published yet".into() } else { msg.chars().take(120).collect() });
    };
    let tag = r["tag_name"].as_str().unwrap_or("");
    let asset = asset_suffix().and_then(|suffix| r["assets"].as_array()?.iter().find(|a| a["name"].as_str().is_some_and(|n| n.ends_with(suffix)))).map(|a| Asset {
        url: a["browser_download_url"].as_str().unwrap_or("").to_string(),
        size: a["size"].as_u64().unwrap_or(0),
        sha256: a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())).unwrap_or("").to_string(),
    });
    Ok(Release {
        latest: tag.trim_start_matches('v').to_string(), newer: semver(tag) > semver(current),
        url: r["html_url"].as_str().unwrap_or("").to_string(), notes: r["body"].as_str().unwrap_or("").chars().take(1500).collect(), asset,
    })
}
/// The newest release, asked for at most once an hour (`force`: once every 30 seconds).
fn release(current: &str, force: bool) -> Result<Release, String> {
    if let Some((at, r)) = &state().lock().unwrap().cache {
        if now_ms() - at < if force { 30_000.0 } else { HOUR_MS } { return Ok(r.clone()); }
    }
    let r = fetch_release(current)?;
    state().lock().unwrap().cache = Some((now_ms(), r.clone()));
    Ok(r)
}

/// The installed copy that an update replaces: the .app bundle on macOS, the folder holding Forge.exe on Windows.
/// The error says why this copy cannot update itself.
#[cfg(target_os = "macos")]
fn install_target() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().and_then(std::fs::canonicalize).map_err(|e| e.to_string())?;
    let app = exe.ancestors().nth(3).filter(|a| a.extension().is_some_and(|x| x == "app") && a.join("Contents/Info.plist").is_file())
        .ok_or("This copy of Forge is a development build, not an app it can replace.")?;
    let parent = std::ffi::CString::new(app.parent().unwrap_or(Path::new("/")).to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
    if unsafe { libc::access(parent.as_ptr(), libc::W_OK) } != 0 {
        return Err("Forge is in a folder it can't change. Move it to Applications, or download the update from the release page.".into());
    }
    Ok(app.to_path_buf())
}
#[cfg(windows)]
fn install_target() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().map(Path::to_path_buf).ok_or("Forge.exe has no folder")?;
    if cfg!(debug_assertions) || !exe.file_name().is_some_and(|n| n.eq_ignore_ascii_case("Forge.exe")) {
        return Err("This copy of Forge is a development build, not an install it can replace.".into());
    }
    let probe = dir.join(".write-test");
    if std::fs::write(&probe, "x").is_err() {
        return Err("Forge is in a folder it can't change (try C:\\Apps\\Forge), or download the update from the release page.".into());
    }
    let _ = std::fs::remove_file(probe);
    Ok(dir)
}
#[cfg(not(any(target_os = "macos", windows)))]
fn install_target() -> Result<PathBuf, String> { Err("In-app update is only available on macOS and Windows.".into()) }

#[tauri::command(async)]
pub fn update_check(app: AppHandle, force: bool) -> Value {
    let current = app.package_info().version.to_string();
    match release(&current, force) {
        Err(e) => json!({ "current": current, "error": e }),
        Ok(r) => {
            let why = if r.asset.is_none() { Some("This release has no package for your system.".to_string()) } else { install_target().err() };
            json!({ "current": current, "latest": r.latest, "newer": r.newer, "url": r.url, "notes": r.notes, "canInstall": why.is_none(), "why": why })
        }
    }
}

fn sha256_file(p: &Path) -> Result<String, String> {
    let mut f = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).map_err(|e| e.to_string())?;
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
/// Where the app sits inside an unpacked package.
fn staged_app(stage: &Path) -> PathBuf { if cfg!(windows) { stage.join("Forge").join("Forge.exe") } else { stage.join("Forge.app").join("Contents").join("Info.plist") } }

fn download(current: &str) -> Result<(), String> {
    let set = |phase: &'static str| state().lock().unwrap().phase = phase;
    let r = release(current, false)?;
    if !r.newer { return Err("already up to date".into()); }
    let a = r.asset.ok_or("this release has no package for your system")?;
    if a.sha256.is_empty() { return Err("the release has no published checksum".into()); }
    if test_source().is_none() && !a.url.starts_with(&format!("https://github.com/{REPO}/releases/download/")) {
        return Err("refusing to download from outside the Forge repository".into());
    }
    let dir = update_dir();
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let zip = dir.join("update.zip");
    { let mut s = state().lock().unwrap(); s.version = r.latest.clone(); s.size = a.size; }
    let o = curl(current, &["-f", "--max-time", "1800", "-o", &zip.to_string_lossy(), &a.url], 1810);
    if !o.ok { return Err(format!("download failed ({})", o.stderr.trim().trim_start_matches("curl: ").chars().take(160).collect::<String>())); }
    set("verify");
    if !sha256_file(&zip)?.eq_ignore_ascii_case(&a.sha256) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err("checksum mismatch, download discarded".into());
    }
    set("extract");
    let stage = dir.join("stage");
    std::fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let (zip_s, stage_s) = (zip.to_string_lossy(), stage.to_string_lossy());
    let o = if cfg!(target_os = "macos") { exec(&sys("ditto"), &["-x", "-k", &zip_s, &stage_s], &dir, &[], Duration::from_secs(300)) }
        else { exec(&sys("tar"), &["-xf", &zip_s, "-C", &stage_s], &dir, &[], Duration::from_secs(300)) };
    if !o.ok { return Err(format!("could not unpack the download ({})", o.stderr.trim().chars().take(160).collect::<String>())); }
    let _ = std::fs::remove_file(&zip);
    if !staged_app(&stage).is_file() { return Err("the package does not contain Forge".into()); }
    let mut s = state().lock().unwrap();
    s.stage = Some(stage);
    s.phase = "ready";
    Ok(())
}

/// Starts the download in the background; update_status reports how far it is.
#[tauri::command]
pub fn update_install(app: AppHandle) -> Value {
    if let Err(e) = install_target() { return json!({ "ok": false, "error": e }); }
    {
        let mut s = state().lock().unwrap();
        if matches!(s.phase, "download" | "verify" | "extract" | "ready" | "applying") { return json!({ "ok": true }); }
        s.phase = "download"; s.error.clear(); s.version.clear(); s.size = 0; s.stage = None;
    }
    let current = app.package_info().version.to_string();
    std::thread::spawn(move || {
        if let Err(e) = download(&current) { let mut s = state().lock().unwrap(); s.phase = "error"; s.error = e; }
    });
    json!({ "ok": true })
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> Value {
    let s = state().lock().unwrap();
    let pct = match s.phase {
        "idle" | "error" => 0,
        "download" => if s.size == 0 { 0 } else { (std::fs::metadata(update_dir().join("update.zip")).map(|m| m.len()).unwrap_or(0) * 100 / s.size).min(100) },
        _ => 100,
    };
    json!({ "current": app.package_info().version.to_string(), "phase": s.phase, "pct": pct, "version": s.version, "error": s.error })
}

#[cfg(target_os = "macos")]
fn start_swap(stage: &Path, target: &Path) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    // Its own process group, so it outlives this process.
    Command::new("/bin/bash").args(["-c", include_str!("update.sh"), "forge-update"]).arg(std::process::id().to_string()).arg(stage).arg(target)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn().map(|_| ()).map_err(|e| e.to_string())
}
#[cfg(windows)]
fn start_swap(stage: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // cmd wants CRLF line ends (labels can be missed otherwise) and reads the file as it goes, so it is copied out first.
    let script = data_dir().join("forge-update.cmd");
    std::fs::write(&script, include_str!("update.cmd").replace("\r\n", "\n").replace('\n', "\r\n")).map_err(|e| e.to_string())?;
    let line = format!("\"\"{}\" {} \"{}\" \"{}\" \"{}\"\"", script.display(), std::process::id(), stage.join("Forge").display(), target.display(), target.join(".forge-old").display());
    let mut c = Command::new(sys("cmd"));
    c.args(["/d", "/s", "/c"]).raw_arg(line).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::util::hide_window(&mut c);
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}
#[cfg(not(any(target_os = "macos", windows)))]
fn start_swap(_stage: &Path, _target: &Path) -> Result<(), String> { Err("In-app update is only available on macOS and Windows.".into()) }

/// Hands the unpacked update to the swap script and quits; the script starts the new version.
#[tauri::command]
pub fn update_apply(app: AppHandle) -> Value {
    let fail = |e: String| json!({ "ok": false, "error": e });
    let stage = { let s = state().lock().unwrap(); if s.phase == "ready" { s.stage.clone() } else { None } };
    let Some(stage) = stage.filter(|s| staged_app(s).is_file()) else { return fail("no update is ready".into()) };
    let target = match install_target() { Ok(t) => t, Err(e) => return fail(e) };
    if let Err(e) = start_swap(&stage, &target) { return fail(e); }
    state().lock().unwrap().phase = "applying";
    app.exit(0);
    json!({ "ok": true })
}

/// Opens the newest release (or the list of releases) in the browser, for a manual download.
#[tauri::command]
pub fn update_open_page() {
    let repo = format!("https://github.com/{REPO}/");
    let url = state().lock().unwrap().cache.as_ref().map(|(_, r)| r.url.clone()).filter(|u| u.starts_with(&repo)).unwrap_or(format!("{repo}releases"));
    let _ = crate::util::open_url(&url);
}
