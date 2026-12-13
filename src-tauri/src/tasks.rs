// Build/run tasks: detection from project files, and running them in a shell with streamed output.
use crate::util::{hide_window, shell};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Serialize)]
pub struct TaskDef { label: String, command: String, cwd: String, #[serde(skip_serializing_if = "Option::is_none")] group: Option<String>, #[serde(skip_serializing_if = "Option::is_none")] project: Option<String> }
const SKIP: &[&str] = &[".git", "node_modules", "bin", "obj", "out", "dist", ".vs", ".idea", "build", "Pods"];
const MANIFESTS: &[&str] = &["CMakeLists.txt", "Cargo.toml", "package.json", "Package.swift", "Makefile", "makefile", "GNUmakefile"];
// npm runs these itself around install/publish/version, or around the script they are named after.
const LIFECYCLE: &[&str] = &["preinstall", "install", "postinstall", "prepublish", "prepublishOnly", "publish", "postpublish", "prepare", "prepack", "postpack", "preversion", "version", "postversion", "dependencies"];
fn package_manager(dir: &Path) -> &'static str {
    if dir.join("pnpm-lock.yaml").is_file() { "pnpm" } else if dir.join("yarn.lock").is_file() { "yarn" }
    else if dir.join("bun.lockb").is_file() || dir.join("bun.lock").is_file() { "bun" } else { "npm" }
}
/// By the first or last part of the name: "build", "build:web" and "web:build" all build.
fn script_group(name: &str) -> &'static str {
    let (first, last) = (name.split(':').next().unwrap_or(name), name.rsplit(':').next().unwrap_or(name));
    // `w` starts the part and is followed by nothing or a non-word character ("build-x" yes, "builder" no).
    let starts = |part: &str, w: &str| part.strip_prefix(w).map(|r| !r.starts_with(|c: char| c.is_alphanumeric() || c == '_')).unwrap_or(false);
    let is = |ws: &[&str]| ws.iter().any(|w| starts(first, w) || starts(last, w));
    if is(&["build", "compile", "bundle", "package"]) { "build" } else if is(&["test"]) { "test" }
    else if is(&["dev", "start", "serve", "preview", "watch"]) { "run" } else { "other" }
}

fn find_files(dir: &Path, d: usize, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let p = e.path();
        if p.is_dir() { if d < 3 && !SKIP.contains(&name.as_str()) { find_files(&p, d + 1, out); } }
        else { let l = name.to_lowercase(); if l.ends_with(".sln") || l.ends_with(".csproj") || MANIFESTS.contains(&name.as_str()) { out.push(p); } }
    }
}
fn s(p: &Path) -> String { p.to_string_lossy().into_owned() }
fn task(label: String, command: String, cwd: &Path, group: &str, project: Option<&Path>) -> TaskDef {
    TaskDef { label, command, cwd: s(cwd), group: Some(group.into()), project: project.map(s) }
}

#[tauri::command(async)]
pub fn task_detect(root: String) -> Vec<TaskDef> {
    let rootp = Path::new(&root);
    let mut files = Vec::new();
    find_files(rootp, 0, &mut files);
    files.sort();
    let rel = |f: &Path| f.strip_prefix(rootp).map(s).unwrap_or_else(|_| s(f));
    let q = |f: &Path| format!("\"{}\"", f.display());
    let ext = |f: &Path, e: &str| f.to_string_lossy().to_lowercase().ends_with(e);
    let mut t = Vec::new();
    // Unity projects: Unity compiles the scripts itself, so offer attaching instead of dotnet build/run.
    let unity_marker = rootp.join("ProjectSettings").join("ProjectVersion.txt");
    let unity = unity_marker.is_file();
    if unity {
        t.push(task("Attach to Unity Editor".into(), String::new(), rootp, "debug", Some(&unity_marker)));
        files.retain(|f| !ext(f, ".sln") && !ext(f, ".csproj"));
    }
    let slns: Vec<&PathBuf> = files.iter().filter(|f| ext(f, ".sln")).collect();
    for f in &slns {
        let dir = f.parent().unwrap_or(rootp);
        t.push(task(format!("Build {}", rel(f)), format!("dotnet build {}", q(f)), dir, "build", None));
        t.push(task(format!("Test {}", rel(f)), format!("dotnet test {}", q(f)), dir, "test", None));
        t.push(task(format!("Clean {}", rel(f)), format!("dotnet clean {}", q(f)), dir, "other", None));
    }
    let exe_re = Regex::new(r"(?i)<OutputType>\s*(Exe|WinExe)").unwrap();
    let sdk_re = Regex::new(r#"Sdk="Microsoft\.NET\.Sdk\.(Web|Worker)""#).unwrap();
    for f in files.iter().filter(|f| ext(f, ".csproj")) {
        let dir = f.parent().unwrap_or(rootp);
        if slns.is_empty() { t.push(task(format!("Build {}", rel(f)), format!("dotnet build {}", q(f)), dir, "build", None)); }
        let is_exe = std::fs::read_to_string(f).map(|x| exe_re.is_match(&x) || sdk_re.is_match(&x)).unwrap_or(true);
        if is_exe {
            t.push(task(format!("Run {}", rel(f)), format!("dotnet run --project {}", q(f)), dir, "run", None));
            t.push(task(format!("Debug {}", rel(f)), String::new(), dir, "debug", Some(f)));
        }
    }
    for f in files.iter().filter(|f| f.file_name().map(|n| n == "CMakeLists.txt").unwrap_or(false)) {
        let dir = f.parent().unwrap_or(rootp);
        if dir != rootp { continue; }
        t.push(task("CMake: Configure".into(), "cmake -S . -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON".into(), dir, "other", None));
        t.push(task("CMake: Build".into(), "cmake --build build".into(), dir, "build", None));
        // Empty command + project: the UI builds, then starts the executable the build produced.
        t.push(task("CMake: Run".into(), String::new(), dir, "run", Some(f)));
        t.push(task("CMake: Debug".into(), String::new(), dir, "debug", Some(f)));
        t.push(task("CMake: Test (ctest)".into(), "ctest --test-dir build --output-on-failure".into(), dir, "test", None));
    }
    // Cargo, npm, SwiftPM and Make projects at the top level or one folder down (a Tauri app keeps its Cargo.toml in src-tauri).
    let near = |f: &Path| f.parent().map(|d| d == rootp || d.parent() == Some(rootp)).unwrap_or(false);
    let at = |f: &Path| { let d = f.parent().unwrap_or(rootp); if d == rootp { String::new() } else { format!(" ({})", rel(d)) } };
    let named = |n: &str| files.iter().filter(|f| f.file_name().map(|x| x == n).unwrap_or(false) && near(f)).cloned().collect::<Vec<_>>();
    let cargo = named("Cargo.toml");
    for f in &cargo {
        let dir = f.parent().unwrap_or(rootp);
        // A workspace member: the workspace's tasks cover it.
        if cargo.iter().any(|o| o != f && o.parent() == dir.parent()) && dir != rootp { continue; }
        let w = at(f);
        let toml = std::fs::read_to_string(f).unwrap_or_default();
        t.push(task(format!("Cargo: Build{w}"), "cargo build".into(), dir, "build", None));
        if toml.lines().any(|l| l.trim_start().starts_with("[[bin]]")) || dir.join("src").join("main.rs").is_file() { t.push(task(format!("Cargo: Run{w}"), "cargo run".into(), dir, "run", None)); }
        t.push(task(format!("Cargo: Test{w}"), "cargo test".into(), dir, "test", None));
        t.push(task(format!("Cargo: Check{w}"), "cargo check".into(), dir, "other", None));
        t.push(task(format!("Cargo: Clippy{w}"), "cargo clippy".into(), dir, "other", None));
    }
    for f in named("package.json") {
        let dir = f.parent().unwrap_or(rootp);
        let Some(pkg) = std::fs::read_to_string(&f).ok().and_then(|x| serde_json::from_str::<Value>(&x).ok()) else { continue };
        let (w, pm) = (at(&f), package_manager(dir));
        t.push(task(format!("{pm}: install{w}"), format!("{pm} install"), dir, "other", None));
        let Some(scripts) = pkg.get("scripts").and_then(Value::as_object) else { continue };
        for name in scripts.keys() {
            let hook = name.strip_prefix("pre").or_else(|| name.strip_prefix("post")).map(|rest| scripts.contains_key(rest)).unwrap_or(false);
            if LIFECYCLE.contains(&name.as_str()) || hook { continue; }
            t.push(task(format!("{pm}: {name}{w}"), format!("{pm} run {name}"), dir, script_group(name), None));
        }
    }
    for f in named("Package.swift") {
        let (dir, w) = (f.parent().unwrap_or(rootp), at(&f));
        t.push(task(format!("Swift: Build{w}"), "swift build".into(), dir, "build", None));
        t.push(task(format!("Swift: Run{w}"), "swift run".into(), dir, "run", None));
        t.push(task(format!("Swift: Test{w}"), "swift test".into(), dir, "test", None));
    }
    if files.iter().any(|f| f.parent() == Some(rootp) && f.file_name().map(|n| n == "Makefile" || n == "makefile" || n == "GNUmakefile").unwrap_or(false)) {
        t.push(task("Make".into(), "make".into(), rootp, "build", None));
        t.push(task("Make: Clean".into(), "make clean".into(), rootp, "other", None));
    }
    // User-defined tasks: <root>/.ide/tasks.json = [{ "label", "command", "cwd"?, "group"? }]
    if let Some(Value::Array(list)) = std::fs::read_to_string(rootp.join(".ide").join("tasks.json")).ok().and_then(|x| serde_json::from_str::<Value>(&x).ok()) {
        for c in list {
            let (Some(label), Some(command)) = (c.get("label").and_then(Value::as_str), c.get("command").and_then(Value::as_str)) else { continue };
            if label.is_empty() || command.is_empty() { continue; }
            let cwd = c.get("cwd").and_then(Value::as_str).map(|x| rootp.join(x)).unwrap_or_else(|| rootp.to_path_buf());
            t.push(TaskDef { label: label.into(), command: command.into(), cwd: s(&cwd), group: Some(c.get("group").and_then(Value::as_str).unwrap_or("other").into()), project: None });
        }
    }
    t
}

fn running() -> &'static Mutex<HashMap<u32, (u32, String)>> { static R: OnceLock<Mutex<HashMap<u32, (u32, String)>>> = OnceLock::new(); R.get_or_init(Default::default) }
static NEXT: AtomicU32 = AtomicU32::new(1);

fn pump<R: Read + Send + 'static>(app: AppHandle, label: String, id: u32, mut r: R) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = r.read(&mut buf) { if n == 0 { break; } crate::windows::emit(&app, &label, "task:data", json!([id, String::from_utf8_lossy(&buf[..n])])); }
    })
}
#[tauri::command(async)]
pub fn task_run(window: WebviewWindow, command: String, cwd: String) -> u32 {
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    let mut cmd = shell(&command);
    cmd.current_dir(&cwd).envs([("DOTNET_NOLOGO", "1"), ("DOTNET_CLI_TELEMETRY_OPTOUT", "1"), ("TERM", "dumb"), ("NO_COLOR", "1")])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    #[cfg(unix)]
    { use std::os::unix::process::CommandExt; cmd.process_group(0); } // own group, so Stop can end the whole tree
    match cmd.spawn() {
        Err(e) => { crate::windows::emit(&app, &label, "task:data", json!([id, format!("Failed to start: {e}\n")])); crate::windows::emit(&app, &label, "task:exit", json!([id, Value::Null])); }
        Ok(mut child) => {
            running().lock().unwrap().insert(id, (child.id(), label.clone()));
            let a = pump(app.clone(), label.clone(), id, child.stdout.take().unwrap());
            let b = pump(app.clone(), label.clone(), id, child.stderr.take().unwrap());
            std::thread::spawn(move || {
                let code = child.wait().ok().and_then(|s| s.code());
                let _ = a.join(); let _ = b.join();
                running().lock().unwrap().remove(&id);
                crate::windows::emit(&app, &label, "task:exit", json!([id, code]));
            });
        }
    }
    id
}
fn kill_pid(pid: u32) {
    #[cfg(unix)]
    unsafe { libc::kill(-(pid as i32), libc::SIGTERM); }
    #[cfg(windows)]
    { let mut c = std::process::Command::new("taskkill"); c.args(["/pid", &pid.to_string(), "/T", "/F"]); hide_window(&mut c); let _ = c.spawn(); }
}
#[tauri::command]
pub fn task_kill(id: u32) { if let Some((pid, _)) = running().lock().unwrap().get(&id) { kill_pid(*pid); } }
/// A window closed: stop its tasks.
pub fn kill_owned(label: &str) { for (pid, owner) in running().lock().unwrap().values() { if owner == label { kill_pid(*pid); } } }
pub fn kill_all() { for (pid, _) in running().lock().unwrap().values() { kill_pid(*pid); } }
