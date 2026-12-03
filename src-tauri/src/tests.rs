// Test explorer backend: finds test projects, lists tests, runs `dotnet test` and parses the TRX results.
use crate::util::exec;
use regex::Regex;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const SKIP: &[&str] = &[".git", "node_modules", "bin", "obj", "out", "dist", ".vs", ".idea", "artifacts"];
fn walk(dir: &Path, d: usize, re: &Regex, out: &mut Vec<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let p = e.path();
        if p.is_dir() { if d < 5 && !SKIP.contains(&name.as_str()) { walk(&p, d + 1, re, out); } }
        else if name.to_lowercase().ends_with(".csproj") && std::fs::read_to_string(&p).map(|x| re.is_match(&x)).unwrap_or(false) { out.push(p.to_string_lossy().into_owned()); }
    }
}
#[tauri::command(async)]
pub fn tests_projects(root: String) -> Vec<String> {
    let re = Regex::new(r"(?i)Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true").unwrap();
    let mut out = Vec::new();
    walk(Path::new(&root), 0, &re, &mut out);
    out.sort();
    out
}
fn dotnet(args: &[&str], cwd: &Path) -> (i32, String) {
    let r = exec("dotnet", args, cwd, &[("DOTNET_NOLOGO", "1"), ("DOTNET_CLI_UI_LANGUAGE", "en")], Duration::from_secs(900));
    (if r.ok { 0 } else { r.code.max(1) }, r.stdout + &r.stderr)
}
fn dir_of(p: &str) -> PathBuf { Path::new(p).parent().unwrap_or(Path::new("/")).to_path_buf() }

#[tauri::command(async)]
pub fn tests_list(project: String) -> Value {
    let (_, out) = dotnet(&["test", &project, "--list-tests", "-c", "Debug"], &dir_of(&project));
    let mut tests: Vec<String> = Vec::new();
    let found = out.find("The following Tests are available:");
    if let Some(i) = found {
        let indented = Regex::new(r"^\s{2,}\S").unwrap();
        for l in out[i..].lines().skip(1) { if indented.is_match(l) { let t = l.trim().to_string(); if !tests.contains(&t) { tests.push(t); } } }
    }
    json!({ "tests": tests, "output": out, "ok": found.is_some() })
}
fn unxml(x: &str) -> String { x.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&") }
fn parse_trx(xml: &str) -> Vec<Value> {
    let item = Regex::new(r"(?s)<UnitTestResult\b([^>]*?)(?:/>|>(.*?)</UnitTestResult>)").unwrap();
    let dur = Regex::new(r"(\d+):(\d+):(\d+(?:\.\d+)?)").unwrap();
    let msg = Regex::new(r"(?s)<Message>(.*?)</Message>").unwrap();
    let stack = Regex::new(r"(?s)<StackTrace>(.*?)</StackTrace>").unwrap();
    let attr = |src: &str, n: &str| Regex::new(&format!(r#"\b{n}="([^"]*)""#)).unwrap().captures(src).map(|c| c[1].to_string());
    let mut out = Vec::new();
    for c in item.captures_iter(xml) {
        let Some(name) = attr(&c[1], "testName") else { continue };
        let body = c.get(2).map(|m| m.as_str()).unwrap_or("");
        let duration = attr(&c[1], "duration").and_then(|d| dur.captures(&d).map(|m| (m[1].parse::<f64>().unwrap_or(0.0) * 3600.0 + m[2].parse::<f64>().unwrap_or(0.0) * 60.0 + m[3].parse::<f64>().unwrap_or(0.0)) * 1000.0)).unwrap_or(0.0);
        out.push(json!({
            "name": unxml(&name), "outcome": attr(&c[1], "outcome").unwrap_or_else(|| "Unknown".into()), "duration": duration,
            "message": msg.captures(body).map(|m| unxml(&m[1])), "stack": stack.captures(body).map(|m| unxml(&m[1]))
        }));
    }
    out
}
#[tauri::command(async)]
pub fn tests_run(project: String, filter: Option<String>) -> Value {
    let dir = std::env::temp_dir().join(format!("ide-trx-{}-{}", std::process::id(), crate::util::now_ms() as u64));
    let _ = std::fs::create_dir_all(&dir);
    let dir_s = dir.to_string_lossy().into_owned();
    let mut args = vec!["test", project.as_str(), "-c", "Debug", "--logger", "trx;LogFileName=results.trx", "--results-directory", dir_s.as_str()];
    if let Some(f) = filter.as_deref().filter(|f| !f.is_empty()) { args.push("--filter"); args.push(f); }
    let (code, output) = dotnet(&args, &dir_of(&project));
    let results = std::fs::read_to_string(dir.join("results.trx")).map(|x| parse_trx(&x)).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    json!({ "code": code, "output": output, "results": results })
}
