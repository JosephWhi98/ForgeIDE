// Language servers (LSP) and debug adapters (DAP) both speak "Content-Length" framed JSON over stdio.
// This module only does process + framing; request/response matching lives in the UI layer.
use crate::util::{find_on_path, hide_window, home, on_path, path_with_tools, tools_dirs};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewWindow};

struct Proc { owner: String, kind: String, stdin: ChildStdin, child: Child }
fn procs() -> &'static Mutex<HashMap<u32, Proc>> { static P: OnceLock<Mutex<HashMap<u32, Proc>>> = OnceLock::new(); P.get_or_init(Default::default) }
static NEXT: AtomicU32 = AtomicU32::new(1);

type Launch = (String, Vec<String>);
fn split_env(v: &str) -> Launch { let mut it = v.split(' ').map(String::from); (it.next().unwrap_or_default(), it.collect()) }

fn lldb_candidates(app: &AppHandle) -> Vec<Launch> {
    let mut out = Vec::new();
    if let Ok(e) = std::env::var("IDE_DAP_LLDB") { if !e.is_empty() { out.push(split_env(&e)); } }
    let exe = if cfg!(windows) { "lldb-dap.exe" } else { "lldb-dap" };
    let mut dirs: Vec<PathBuf> = tools_dirs(app).into_iter().map(|d| d.join("lldb")).collect();
    for d in ["/opt/homebrew/opt/lldb/bin", "/opt/homebrew/opt/llvm/bin", "/usr/local/opt/lldb/bin", "/usr/local/opt/llvm/bin", "C:\\Program Files\\LLVM\\bin"] { dirs.push(PathBuf::from(d)); }
    for d in dirs { let p = d.join(exe); if p.is_file() { out.push((p.to_string_lossy().into_owned(), vec![])); } }
    out.push(("lldb-dap".into(), vec![]));
    out
}
fn netcoredbg_candidates(app: &AppHandle) -> Vec<Launch> {
    let mut out = Vec::new();
    if let Ok(e) = std::env::var("IDE_DAP_NETCOREDBG") { if !e.is_empty() { out.push(split_env(&e)); } }
    let exe = if cfg!(windows) { "netcoredbg.exe" } else { "netcoredbg" };
    let arg = vec!["--interpreter=vscode".to_string()];
    let mut paths: Vec<PathBuf> = tools_dirs(app).into_iter().map(|d| d.join("netcoredbg").join(exe)).collect();
    paths.push(home().join(".dotnet").join("tools").join(exe));
    for p in paths { if p.is_file() { out.push((p.to_string_lossy().into_owned(), arg.clone())); } }
    out.push(("netcoredbg".into(), arg));
    out
}
// Unity (Mono) adapter: DotRush's monodbg, a .NET program started with `dotnet monodbg.dll`.
fn unity_candidates(app: &AppHandle) -> Vec<Launch> {
    let mut out = Vec::new();
    if let Ok(e) = std::env::var("IDE_DAP_UNITY") { if !e.is_empty() { out.push(split_env(&e)); } }
    // Prefer a .NET runtime shipped next to the adapter (.tools/dotnet); otherwise use the one on PATH.
    let exe = if cfg!(windows) { "dotnet.exe" } else { "dotnet" };
    let dotnet = tools_dirs(app).into_iter().map(|d| d.join("dotnet").join(exe)).find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "dotnet".into());
    for d in tools_dirs(app) {
        let p = d.join("unity-debug").join("monodbg.dll");
        if p.is_file() { out.push((dotnet.clone(), vec![p.to_string_lossy().into_owned()])); }
    }
    out
}
/// Language servers per key, in order of preference. Keep in step with SERVERS in src/main/lsp.ts.
fn lsp_servers(key: &str) -> Vec<(&'static str, &'static [&'static str])> {
    match key {
        "clangd" => vec![("clangd", &["--background-index", "--header-insertion=never"])],
        "csharp" => vec![("csharp-ls", &[])],
        "rust" => vec![("rust-analyzer", &[])],
        // TypeScript 7 has no tsserver for typescript-language-server to drive, but its tsc is a language server itself.
        "typescript" => vec![("typescript-language-server", &["--stdio"]), ("tsc", &["--lsp", "--stdio"]), ("tsgo", &["--lsp", "--stdio"])],
        "python" => vec![("pyright-langserver", &["--stdio"]), ("basedpyright-langserver", &["--stdio"]), ("pylsp", &[]), ("jedi-language-server", &[])],
        "swift" => vec![("sourcekit-lsp", &[])],
        "bash" => vec![("bash-language-server", &["start"])],
        "toml" => vec![("taplo", &["lsp", "stdio"])],
        "cmake" => vec![("cmake-language-server", &[])],
        _ => vec![],
    }
}
fn candidates(app: &AppHandle, kind: &str, key: &str) -> Vec<Launch> {
    match (kind, key) {
        // Language servers: the first one found on PATH runs. Keys match SERVER_FOR in src/renderer/lsp.ts.
        ("lsp", key) => {
            let path = path_with_tools();
            lsp_servers(key).into_iter()
                .filter_map(|(c, a)| find_on_path(c, &path).map(|p| (p.to_string_lossy().into_owned(), a.iter().map(|x| x.to_string()).collect())))
                .collect()
        }
        ("dap", "lldb") => lldb_candidates(app),
        ("dap", "netcoredbg") => netcoredbg_candidates(app),
        ("dap", "unity") => unity_candidates(app),
        _ => vec![],
    }
}

#[tauri::command(async)]
pub fn dap_check(app: AppHandle, key: String) -> Value {
    let path = path_with_tools();
    if key == "unity" {
        // The adapter itself needs the .NET runtime, so both must be present.
        let c = unity_candidates(&app);
        let ok = c.first().map(|(cmd, _)| cmd != "dotnet" || on_path("dotnet", &path)).unwrap_or(false);
        return json!({ "ok": ok, "installDir": crate::util::data_dir().join("tools").join("unity-debug").to_string_lossy() });
    }
    let install = crate::util::data_dir().join("tools").join(if key == "lldb" { "lldb" } else { "netcoredbg" });
    let ok = candidates(&app, "dap", &key).iter().any(|(c, _)| if c.contains('/') || c.contains('\\') { PathBuf::from(c).is_file() } else { on_path(c, &path) });
    json!({ "ok": ok, "installDir": install.to_string_lossy() })
}

#[tauri::command(async)]
/// `from` skips the first candidates (the page asks for the next one when a server starts but fails to initialise).
pub fn rpc_start(window: WebviewWindow, kind: String, key: String, cwd: String, from: Option<usize>) -> Value {
    let app = window.app_handle().clone();
    let cands = candidates(&app, &kind, &key);
    if cands.is_empty() {
        if let Some((first, _)) = lsp_servers(&key).first().filter(|_| kind == "lsp") { return json!({ "error": format!("\"{first}\" not found on PATH") }); }
        return json!({ "error": format!("Nothing configured for \"{key}\"") });
    }
    let mut last = String::new();
    let count = cands.len();
    for (index, (command, args)) in cands.into_iter().enumerate().skip(from.unwrap_or(0)) {
        let mut cmd = Command::new(&command);
        cmd.args(&args).current_dir(&cwd).env("PATH", path_with_tools()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        hide_window(&mut cmd);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => { last = if e.kind() == std::io::ErrorKind::NotFound { format!("\"{command}\" not found on PATH") } else { e.to_string() }; continue; }
        };
        let id = NEXT.fetch_add(1, Ordering::SeqCst);
        let mut stdout = child.stdout.take().unwrap();
        let stdin = child.stdin.take().unwrap();
        procs().lock().unwrap().insert(id, Proc { owner: window.label().to_string(), kind: kind.clone(), stdin, child });
        let (app2, label) = (app.clone(), window.label().to_string());
        std::thread::spawn(move || {
            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 65536];
            'read: loop {
                match stdout.read(&mut chunk) { Ok(0) | Err(_) => break, Ok(n) => buf.extend_from_slice(&chunk[..n]) }
                loop {
                    let Some(h) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { break };
                    let header = String::from_utf8_lossy(&buf[..h]).to_ascii_lowercase();
                    let len = header.split("content-length:").nth(1).and_then(|s| s.trim().split(|c: char| !c.is_ascii_digit()).next().and_then(|d| d.parse::<usize>().ok()));
                    let Some(len) = len else { buf.drain(..h + 4); continue };
                    let start = h + 4;
                    if buf.len() < start + len { break; }
                    let body = String::from_utf8_lossy(&buf[start..start + len]).into_owned();
                    buf.drain(..start + len);
                    if !crate::windows::emit(&app2, &label, "rpc:msg", json!([id, body])) { break 'read; }
                }
            }
            if let Some(mut p) = procs().lock().unwrap().remove(&id) { let _ = p.child.kill(); let _ = p.child.wait(); }
            crate::windows::emit(&app2, &label, "rpc:exit", json!([id]));
        });
        return if index + 1 < count { json!({ "id": id, "next": index + 1 }) } else { json!({ "id": id }) };
    }
    json!({ "error": if !last.is_empty() { last } else if from.unwrap_or(0) > 0 { "no other server to try".to_string() } else { "could not be started".to_string() } })
}
#[tauri::command]
pub fn rpc_send(id: u32, body: String) -> bool {
    let mut p = procs().lock().unwrap();
    let Some(proc) = p.get_mut(&id) else { return false };
    let ok = proc.stdin.write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes()).and_then(|_| proc.stdin.write_all(body.as_bytes())).and_then(|_| proc.stdin.flush());
    ok.is_ok()
}
#[tauri::command]
pub fn rpc_stop(id: u32) { if let Some(p) = procs().lock().unwrap().get_mut(&id) { let _ = p.child.kill(); } }
#[tauri::command]
pub fn rpc_stop_kind(window: WebviewWindow, kind: String) { for p in procs().lock().unwrap().values_mut() { if p.kind == kind && p.owner == window.label() { let _ = p.child.kill(); } } }
/// A window closed: end its language servers and debug adapters.
pub fn kill_owned(label: &str) { for p in procs().lock().unwrap().values_mut() { if p.owner == label { let _ = p.child.kill(); } } }
pub fn kill_all() { for p in procs().lock().unwrap().values_mut() { let _ = p.child.kill(); } }
