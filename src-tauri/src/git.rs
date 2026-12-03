// Thin wrapper over the git CLI. Never prompts for credentials (a hung prompt would freeze the UI).
use crate::util::exec;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

struct R { ok: bool, out: String, err: String }
fn git(cwd: &str, args: &[&str], secs: u64) -> R {
    let mut a = vec!["-c", "core.quotepath=false"];
    a.extend_from_slice(args);
    let o = exec("git", &a, Path::new(cwd), &[("GIT_TERMINAL_PROMPT", "0"), ("GIT_OPTIONAL_LOCKS", "0"), ("LC_ALL", "C")], Duration::from_secs(secs));
    R { ok: o.ok, out: o.stdout, err: o.stderr.trim().to_string() }
}
fn res(r: R) -> Value { json!({ "ok": r.ok, "out": r.out, "err": r.err }) }
fn rel(top: &str, p: &str) -> String { Path::new(p).strip_prefix(top).map(|x| x.to_string_lossy().into_owned()).unwrap_or_else(|_| p.to_string()).replace('\\', "/") }
fn rels(top: &str, paths: &[String]) -> Vec<String> { paths.iter().map(|p| rel(top, p)).collect() }

#[tauri::command(async)]
pub fn git_status(root: String) -> Value {
    let top = git(&root, &["rev-parse", "--show-toplevel"], 30);
    if !top.ok { return json!({ "isRepo": false, "ahead": 0, "behind": 0, "files": [] }); }
    let top_dir = top.out.trim().to_string();
    let st = git(&root, &["status", "--porcelain=v1", "-b", "-z", "-uall"], 30);
    let mut o = json!({ "isRepo": true, "top": top_dir, "ahead": 0, "behind": 0, "files": [] });
    if !st.ok { return o; }
    let mut parts = st.out.split('\0');
    let head = parts.next().unwrap_or("");
    let re = Regex::new(r"^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$").unwrap();
    if let Some(c) = re.captures(head) {
        let mut branch = c[1].to_string();
        if branch.starts_with("HEAD (no branch)") {
            o["detached"] = json!(true);
            let short = git(&root, &["rev-parse", "--short", "HEAD"], 30).out.trim().to_string();
            branch = if short.is_empty() { "HEAD".into() } else { short };
        }
        o["branch"] = json!(branch);
        if let Some(u) = c.get(2) { o["upstream"] = json!(u.as_str()); }
        let extra = c.get(3).map(|m| m.as_str()).unwrap_or("");
        let num = |k: &str| Regex::new(&format!(r"{k} (\d+)")).unwrap().captures(extra).and_then(|m| m[1].parse::<u32>().ok()).unwrap_or(0);
        o["ahead"] = json!(num("ahead")); o["behind"] = json!(num("behind"));
    }
    let mut files = Vec::new();
    while let Some(e) = parts.next() {
        if e.len() < 4 || !e.is_char_boundary(3) { continue; }
        let (x, y, path) = (&e[0..1], &e[1..2], &e[3..]);
        let mut f = json!({ "path": path, "abs": Path::new(&top_dir).join(path).to_string_lossy(), "x": x, "y": y });
        if x == "R" || x == "C" { if let Some(orig) = parts.next() { f["orig"] = json!(orig); } }
        files.push(f);
    }
    o["files"] = json!(files);
    o
}

// Changed line ranges of a file against HEAD, for the editor gutter.
#[tauri::command(async)]
pub fn git_diff_lines(file: String) -> Value {
    let dir = Path::new(&file).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let d = git(&dir, &["diff", "-U0", "--no-color", "HEAD", "--", &file], 30);
    if !d.ok || d.out.is_empty() {
        // No HEAD yet, or nothing reported: an untracked file counts as entirely added.
        if git(&dir, &["ls-files", "--error-unmatch", "--", &file], 30).ok { return json!([]); }
        if !git(&dir, &["rev-parse", "--is-inside-work-tree"], 30).ok { return json!([]); }
        return match std::fs::read_to_string(&file) { Ok(t) => json!([{ "start": 1, "end": t.split('\n').count().max(1), "kind": "add" }]), Err(_) => json!([]) };
    }
    let re = Regex::new(r"(?m)^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@").unwrap();
    let mut out = Vec::new();
    for c in re.captures_iter(&d.out) {
        let n = |i: usize, def: u32| c.get(i).and_then(|m| m.as_str().parse::<u32>().ok()).unwrap_or(def);
        let (old_n, start, cnt) = (n(2, 1), n(3, 1), n(4, 1));
        if cnt == 0 { out.push(json!({ "start": start.max(1), "end": start.max(1), "kind": "del" })); }
        else { out.push(json!({ "start": start, "end": start + cnt - 1, "kind": if old_n == 0 { "add" } else { "mod" } })); }
    }
    json!(out)
}
#[tauri::command(async)]
pub fn git_show(top: String, path: String) -> String { let r = git(&top, &["show", &format!("HEAD:{}", rel(&top, &path))], 30); if r.ok { r.out } else { String::new() } }
// What a commit would contain: summary and patch of the staged changes (for "Write commit message").
#[tauri::command(async)]
pub fn git_diff_staged(top: String) -> Value {
    let cut = |s: String, n: usize| s.chars().take(n).collect::<String>();
    let stat = git(&top, &["diff", "--cached", "--no-color", "--stat=100"], 30);
    let diff = git(&top, &["diff", "--cached", "--no-color", "--no-ext-diff", "-U2"], 30);
    json!({ "stat": cut(stat.out, 4000), "diff": cut(diff.out, 400000) })
}
fn with_paths(top: &str, head: &[&str], paths: &[String]) -> Value {
    let p = rels(top, paths);
    let mut a: Vec<&str> = head.to_vec();
    a.extend(p.iter().map(|x| x.as_str()));
    res(git(top, &a, 30))
}
#[tauri::command(async)]
pub fn git_stage(top: String, paths: Vec<String>) -> Value { with_paths(&top, &["add", "--"], &paths) }
#[tauri::command(async)]
pub fn git_unstage(top: String, paths: Vec<String>) -> Value { with_paths(&top, &["reset", "-q", "--"], &paths) }
#[derive(Deserialize)]
pub struct Discard { path: String, untracked: bool }
#[tauri::command(async)]
pub fn git_discard(top: String, items: Vec<Discard>) -> Value {
    for it in items {
        if it.untracked { if let Err(e) = trash::delete(Path::new(&top).join(&it.path)) { return json!({ "ok": false, "out": "", "err": e.to_string() }); } }
        else { let r = git(&top, &["checkout", "--", &it.path], 30); if !r.ok { return res(r); } }
    }
    json!({ "ok": true, "out": "", "err": "" })
}
#[tauri::command(async)]
pub fn git_commit(top: String, message: String, amend: bool) -> Value {
    let mut a = vec!["commit"]; if amend { a.push("--amend"); } a.push("-m"); a.push(&message);
    res(git(&top, &a, 60))
}
#[tauri::command(async)]
pub fn git_branches(top: String) -> Value {
    let r = git(&top, &["branch", "-a", "--format=%(refname:short)\t%(HEAD)\t%(refname)"], 30);
    json!(r.out.lines().filter(|l| !l.is_empty()).filter_map(|l| {
        let mut p = l.split('\t');
        let (name, head, rf) = (p.next()?, p.next()?, p.next()?);
        if name.ends_with("/HEAD") || rf.ends_with("/HEAD") { return None; }
        Some(json!({ "name": name, "current": head == "*", "remote": rf.starts_with("refs/remotes/") }))
    }).collect::<Vec<_>>())
}
#[tauri::command(async)]
pub fn git_checkout(top: String, name: String, create: bool) -> Value { res(if create { git(&top, &["checkout", "-b", &name], 30) } else { git(&top, &["checkout", &name], 30) }) }
#[tauri::command(async)]
pub fn git_fetch(top: String) -> Value { res(git(&top, &["fetch", "--prune"], 120)) }
#[tauri::command(async)]
pub fn git_pull(top: String) -> Value { res(git(&top, &["pull"], 120)) }
#[tauri::command(async)]
pub fn git_push(top: String) -> Value {
    let r = git(&top, &["push"], 120);
    if !r.ok && r.err.to_lowercase().contains("no upstream branch") { return res(git(&top, &["push", "-u", "origin", "HEAD"], 120)); }
    res(r)
}
#[tauri::command(async)]
pub fn git_log(top: String) -> Value {
    let r = git(&top, &["log", "-n", "40", "--pretty=format:%h%x1f%an%x1f%ar%x1f%s"], 30);
    json!(r.out.lines().filter(|l| !l.is_empty()).map(|l| { let p: Vec<&str> = l.split('\x1f').collect(); json!({ "hash": p.first(), "author": p.get(1), "when": p.get(2), "subject": p.get(3) }) }).collect::<Vec<_>>())
}
#[tauri::command(async)]
pub fn git_init(dir: String) -> Value { res(git(&dir, &["init"], 30)) }
#[tauri::command(async)]
pub fn git_clone(url: String, parent: String) -> Value { res(git(&parent, &["clone", "--", &url], 600)) }
