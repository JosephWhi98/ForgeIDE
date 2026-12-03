// Debug helpers: locating the program a project builds.
use crate::util::{exec, mtime_ms};
use regex::Regex;
use std::path::{Path, PathBuf};
use std::time::Duration;

// Ask MSBuild where the build output really goes (Directory.Build.props, ArtifactsPath, custom OutputPath, RIDs).
fn msbuild_target_path(csproj: &Path) -> Option<String> {
    let r = exec("dotnet", &["msbuild", &csproj.to_string_lossy(), "-getProperty:TargetPath", "-p:Configuration=Debug", "-nologo"],
        csproj.parent()?, &[("DOTNET_NOLOGO", "1")], Duration::from_secs(60));
    let p = r.stdout.trim().lines().last()?.trim().to_string();
    (r.ok && !p.is_empty() && Path::new(&p).exists()).then_some(p)
}

#[tauri::command(async)]
pub fn debug_find_dll(csproj: String) -> Option<String> {
    let proj = Path::new(&csproj);
    if let Some(p) = msbuild_target_path(proj) { return Some(p); }
    let dir = proj.parent()?;
    let mut name = proj.file_stem()?.to_string_lossy().into_owned();
    if let Ok(x) = std::fs::read_to_string(proj) { if let Some(c) = Regex::new(r"<AssemblyName>\s*([^<]+?)\s*<").unwrap().captures(&x) { name = c[1].to_string(); } }
    let target = format!("{name}.dll");
    let mut hits: Vec<(PathBuf, f64)> = Vec::new();
    fn walk(d: &Path, depth: usize, target: &str, hits: &mut Vec<(PathBuf, f64)>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() { if depth < 3 { walk(&p, depth + 1, target, hits); } }
            else if e.file_name().to_string_lossy() == target { let m = mtime_ms(&p); hits.push((p, m)); }
        }
    }
    walk(&dir.join("bin"), 0, &target, &mut hits);
    let is_debug = |p: &PathBuf| p.components().any(|c| c.as_os_str() == "Debug");
    let mut pool: Vec<_> = if hits.iter().any(|h| is_debug(&h.0)) { hits.into_iter().filter(|h| is_debug(&h.0)).collect() } else { hits };
    pool.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
    pool.first().map(|h| h.0.to_string_lossy().into_owned())
}

// The C++ executable a CMake project builds. Preference: the target named like project(), then targets built by
// default, then EXCLUDE_FROM_ALL targets (dev tools), then any binary under build/; newest first within each.
#[tauri::command(async)]
pub fn debug_find_exe(cmake_lists: String, build_dir: Option<String>) -> Option<String> {
    let file = Path::new(&cmake_lists);
    let dir = file.parent()?;
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let project = Regex::new(r"(?i)\bproject\s*\(\s*([\w.+-]+)").unwrap().captures(&text).map(|c| c[1].to_lowercase());
    // (target, declared at least once without EXCLUDE_FROM_ALL)
    let names: Vec<(String, bool)> = Regex::new(r"(?i)add_executable\s*\(\s*([\w.+-]+)((?:\s+(?:WIN32|MACOSX_BUNDLE))*\s+EXCLUDE_FROM_ALL)?").unwrap()
        .captures_iter(&text).map(|c| (c[1].to_string(), c.get(2).is_none())).collect();
    let skip = Regex::new(r"(?i)\.(so|dylib|a|lib|dll|o|obj|pdb|ilk|cmake|txt|json|ninja|py|sh)$").unwrap();
    let mut hits: Vec<(PathBuf, f64, String)> = Vec::new();
    fn walk(d: &Path, depth: usize, skip: &Regex, hits: &mut Vec<(PathBuf, f64, String)>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let p = e.path();
            if p.is_dir() { if depth < 4 && name != "CMakeFiles" && !name.ends_with(".dSYM") { walk(&p, depth + 1, skip, hits); } continue; }
            if !p.is_file() || skip.is_match(&name) { continue; }
            #[cfg(unix)]
            let is_exe = { use std::os::unix::fs::PermissionsExt; e.metadata().map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false) };
            #[cfg(not(unix))]
            let is_exe = name.to_lowercase().ends_with(".exe");
            if is_exe { let m = mtime_ms(&p); let stem = name.strip_suffix(".exe").or_else(|| name.strip_suffix(".EXE")).unwrap_or(&name).to_string(); hits.push((p, m, stem)); }
        }
    }
    // A named build folder (Run uses build/, Debug uses build-debug/) is searched alone, so the two never mix.
    match &build_dir {
        Some(b) => walk(&dir.join(b), 0, &skip, &mut hits),
        None => for b in ["build", "out", "cmake-build-debug", "bin"] { walk(&dir.join(b), 0, &skip, &mut hits); }
    }
    let rank = |stem: &str| -> u8 {
        if !names.iter().any(|n| n.0 == stem) { 3 }
        else if project.as_deref() == Some(stem.to_lowercase().as_str()) { 0 }
        else if names.iter().any(|n| n.0 == stem && n.1) { 1 } else { 2 }
    };
    hits.sort_by(|a, b| rank(&a.2).cmp(&rank(&b.2)).then(b.1.partial_cmp(&a.1).unwrap()));
    hits.first().map(|h| h.0.to_string_lossy().into_owned())
}

/// Is the folder a Unity project, and is its editor running? Unity writes Library/EditorInstance.json while open.
#[tauri::command(async)]
pub fn debug_unity_info(root: String) -> serde_json::Value {
    use serde_json::json;
    let rootp = Path::new(&root);
    let Ok(pv) = std::fs::read_to_string(rootp.join("ProjectSettings").join("ProjectVersion.txt")) else { return json!({ "isUnity": false, "running": false }) };
    let version = Regex::new(r"m_EditorVersion:\s*(\S+)").unwrap().captures(&pv).map(|c| c[1].to_string());
    let pid = std::fs::read_to_string(rootp.join("Library").join("EditorInstance.json")).ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("process_id").and_then(|p| p.as_i64()))
        .filter(|p| *p > 0);
    let Some(pid) = pid else { return json!({ "isUnity": true, "version": version, "running": false }) };
    #[cfg(unix)]
    let running = unsafe { libc::kill(pid as libc::pid_t, 0) == 0 } || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
    #[cfg(not(unix))]
    let running = true; // Unity removes the file on exit; a stale one just leads to a failed connection.
    json!({ "isUnity": true, "version": version, "pid": pid, "port": 56000 + (pid % 1000), "running": running })
}
