// Shared helpers: data directory, bundled tools, and running a child process with a timeout.
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Same folder the Electron build used, so sessions and settings carry over.
pub fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("IDE_USER_DATA") { if !d.is_empty() { return PathBuf::from(d); } }
    dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("custom-ide")
}

/// Directories that may hold bundled tools (.tools/netcoredbg, .tools/lldb).
pub fn tools_dirs(app: &tauri::AppHandle) -> Vec<PathBuf> {
    use tauri::Manager;
    let mut v = Vec::new();
    if let Ok(d) = std::env::var("FORGE_TOOLS") { v.push(PathBuf::from(d)); }
    if let Ok(r) = app.path().resource_dir() { v.push(r.join(".tools")); }
    v.push(data_dir().join("tools"));
    v.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(".tools"));
    v
}

pub fn home() -> PathBuf { dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")) }

/// PATH with the folders `dotnet tool install` and `cargo install`/rustup put programs in appended (csharp-ls, netcoredbg,
/// rust-analyzer), for apps whose login shell does not add them.
pub fn path_with_tools() -> String {
    let sep = if cfg!(windows) { ";" } else { ":" };
    format!("{}{sep}{}{sep}{}", std::env::var("PATH").unwrap_or_default(), home().join(".dotnet").join("tools").display(), home().join(".cargo").join("bin").display())
}

pub struct Out { pub ok: bool, pub code: i32, pub stdout: String, pub stderr: String }

/// Runs a program to completion, capturing output. Kills it when the timeout passes.
pub fn exec(program: &str, args: &[&str], cwd: &Path, envs: &[(&str, &str)], timeout: Duration) -> Out {
    let mut cmd = Command::new(program);
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in envs { cmd.env(k, v); }
    hide_window(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Out { ok: false, code: -1, stdout: String::new(), stderr: e.to_string() },
    };
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let t1 = std::thread::spawn(move || { let mut b = Vec::new(); let _ = so.read_to_end(&mut b); b });
    let t2 = std::thread::spawn(move || { let mut b = Vec::new(); let _ = se.read_to_end(&mut b); b });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) => {
                if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); break None; }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => break None,
        }
    };
    let stdout = String::from_utf8_lossy(&t1.join().unwrap_or_default()).into_owned();
    let mut stderr = String::from_utf8_lossy(&t2.join().unwrap_or_default()).into_owned();
    let code = status.and_then(|s| s.code()).unwrap_or(1);
    if status.is_none() && stderr.is_empty() { stderr = "timed out".into(); }
    Out { ok: status.map(|s| s.success()).unwrap_or(false), code, stdout, stderr }
}

#[cfg(windows)]
pub fn hide_window(cmd: &mut Command) { use std::os::windows::process::CommandExt; cmd.creation_flags(0x08000000); }
#[cfg(not(windows))]
pub fn hide_window(_cmd: &mut Command) {}

/// A command line for the system shell (cmd on Windows, sh elsewhere). On Windows the line is handed over as it is:
/// the usual argument quoting turns `"C:\a b\x.sln"` into `\"C:\a b\x.sln\"`, which cmd does not understand.
#[cfg(windows)]
pub fn shell(command: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut c = Command::new("cmd");
    c.args(["/d", "/s", "/c"]).raw_arg(format!("\"{command}\""));
    c
}
#[cfg(not(windows))]
pub fn shell(command: &str) -> Command { let mut c = Command::new("/bin/sh"); c.args(["-c", command]); c }

/// Opens an address in the default browser.
pub fn open_url(url: &str) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    let r = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let r = Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = Command::new("xdg-open").arg(url).spawn();
    r.map(|_| ())
}

/// The real absolute path (links resolved), or None when it does not exist.
pub fn canon(p: impl AsRef<Path>) -> Option<String> {
    let s = std::fs::canonicalize(p).ok()?.to_string_lossy().into_owned();
    Some(if cfg!(windows) { plain_path(&s) } else { s })
}
/// Windows gives canonical paths as `\\?\C:\dir` or `\\?\UNC\server\share`. cmd refuses to start in such a folder and
/// the page compares paths as text, so they are turned back into `C:\dir` and `\\server\share`.
fn plain_path(s: &str) -> String {
    if let Some(r) = s.strip_prefix(r"\\?\UNC\") { format!(r"\\{r}") } else { s.strip_prefix(r"\\?\").unwrap_or(s).to_string() }
}

/// Is `name` an executable somewhere on PATH?
pub fn on_path(name: &str, path: &str) -> bool { find_on_path(name, path).is_some() }
/// Where `name` is on PATH. On Windows npm installs programs as .cmd files, which `Command` runs when given their full path.
pub fn find_on_path(name: &str, path: &str) -> Option<PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat", ""] } else { &[""] };
    for dir in std::env::split_paths(path) {
        for e in exts { let p = dir.join(format!("{name}{e}")); if p.is_file() { return Some(p); } }
    }
    None
}

pub fn mtime_ms(p: &Path) -> f64 {
    std::fs::metadata(p).ok().and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}
pub fn now_ms() -> f64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0) }
