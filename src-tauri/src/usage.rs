// Claude Code usage. Token counts come from local session transcripts; the session/week percentages come from
// Claude Code's own status-line data (the numbers behind /usage), captured by a hook this app installs only for
// Claude sessions it starts. No credentials or network access.
use crate::util::{data_dir, home, mtime_ms, now_ms};
use chrono::{DateTime, Local, TimeZone};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const HOUR: f64 = 3_600_000.0;
fn limits_file() -> PathBuf { data_dir().join("claude-rate-limits.json") }

/// `forge --statusline-hook <file>`: Claude Code pipes its status JSON to us. Save the rate limits, then hand the
/// same input to the user's own status line command (if any) so their setup keeps working.
pub fn run_hook(file: &str) {
    let mut raw = String::new();
    let _ = std::io::stdin().read_to_string(&mut raw);
    if let Ok(j) = serde_json::from_str::<Value>(&raw) {
        if let Some(rl) = j.get("rate_limits").filter(|v| !v.is_null()) {
            let tmp = format!("{file}.tmp");
            if std::fs::write(&tmp, json!({ "rate_limits": rl, "receivedAt": now_ms() as u64 }).to_string()).is_ok() { let _ = std::fs::rename(&tmp, file); }
        }
    }
    let cmd = std::fs::read_to_string(home().join(".claude").join("settings.json")).ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|j| j.get("statusLine")?.get("command")?.as_str().map(String::from));
    let Some(cmd) = cmd else { return };
    let mut c = crate::util::shell(&cmd);
    crate::util::hide_window(&mut c); // this hook has no console of its own on Windows, so cmd would open one
    if let Ok(mut child) = c.stdin(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn() {
        if let Some(mut si) = child.stdin.take() { let _ = si.write_all(raw.as_bytes()); }
        let _ = child.wait();
    }
}

fn prepare_hook() -> Option<String> {
    let dir = data_dir().join("claude-hook");
    std::fs::create_dir_all(&dir).ok()?;
    let exe = std::env::current_exe().ok()?;
    let wrapper = dir.join(if cfg!(windows) { "statusline.cmd" } else { "statusline.sh" });
    let body = if cfg!(windows) { format!("@echo off\r\n\"{}\" --statusline-hook \"{}\"\r\n", exe.display(), limits_file().display()) }
        else { format!("#!/bin/sh\nexec \"{}\" --statusline-hook \"{}\"\n", exe.display(), limits_file().display()) };
    std::fs::write(&wrapper, body).ok()?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)); }
    let settings = dir.join("settings.json");
    std::fs::write(&settings, json!({ "statusLine": { "type": "command", "command": format!("\"{}\"", wrapper.display()) } }).to_string()).ok()?;
    Some(settings.to_string_lossy().into_owned())
}
/// `claude` typed into a terminal by the IDE gets our status-line hook added.
/// With `headroom` (path of the headroom executable) it is started through `headroom wrap claude`, which passes the flag on.
pub fn claude_command(command: &str, headroom: Option<&str>) -> String {
    if command.trim() != "claude" { return command.to_string(); }
    let args = prepare_hook().map(|s| format!(" --settings \"{s}\"")).unwrap_or_default();
    headroom.and_then(|h| crate::headroom::wrap(h, &args)).unwrap_or_else(|| format!("claude{args}"))
}
fn read_limits() -> Value {
    let Some(j) = std::fs::read_to_string(limits_file()).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { return Value::Null };
    let pick = |k: &str| -> Value {
        let x = &j["rate_limits"][k];
        match x["used_percentage"].as_f64() { Some(p) => json!({ "pct": p, "resetsAt": x["resets_at"].as_f64().unwrap_or(0.0) * 1000.0 }), None => Value::Null }
    };
    let mut o = json!({ "receivedAt": j["receivedAt"] });
    for (k, name) in [("five_hour", "fiveHour"), ("seven_day", "sevenDay")] { let v = pick(k); if !v.is_null() { o[name] = v; } }
    o
}

#[derive(Clone)]
struct Entry { t: f64, key: String, input: f64, output: f64, cache_create: f64, cache_read: f64 }
#[derive(Default, Clone, Copy)]
struct Tok { input: f64, output: f64, cache_create: f64, cache_read: f64, messages: f64 }
impl Tok {
    fn add(&mut self, e: &Entry) { self.input += e.input; self.output += e.output; self.cache_create += e.cache_create; self.cache_read += e.cache_read; self.messages += 1.0; }
    fn bill(&self) -> f64 { self.input + self.output + self.cache_create }
    fn json(&self) -> Value { json!({ "input": self.input, "output": self.output, "cacheCreate": self.cache_create, "cacheRead": self.cache_read, "messages": self.messages }) }
}
type Cache = HashMap<PathBuf, (f64, u64, Vec<Entry>)>;
fn cache() -> &'static Mutex<Cache> { static C: OnceLock<Mutex<Cache>> = OnceLock::new(); C.get_or_init(Default::default) }

fn parse_file(path: &PathBuf) -> Vec<Entry> {
    let mut out = Vec::new();
    let Ok(f) = std::fs::File::open(path) else { return out };
    let mut reader = BufReader::new(f);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes) { Ok(0) | Err(_) => break, Ok(_) => {} }
        let line = String::from_utf8_lossy(&bytes);
        if !line.contains("\"usage\"") { continue; }
        let Ok(j) = serde_json::from_str::<Value>(&line) else { continue }; // partial line while Claude is writing
        let u = &j["message"]["usage"];
        if !u.is_object() || j["type"] != "assistant" { continue; }
        let Some(t) = j["timestamp"].as_str().and_then(|s| DateTime::parse_from_rfc3339(s).ok()).map(|d| d.timestamp_millis() as f64) else { continue };
        let n = |k: &str| u[k].as_f64().unwrap_or(0.0);
        out.push(Entry {
            t, key: format!("{}:{}", j["message"]["id"].as_str().unwrap_or(""), j["requestId"].as_str().unwrap_or("")),
            input: n("input_tokens"), output: n("output_tokens"), cache_create: n("cache_creation_input_tokens"), cache_read: n("cache_read_input_tokens"),
        });
    }
    out
}

#[tauri::command(async)]
pub fn usage_get(root: Option<String>) -> Value {
    let now = now_ms();
    let base = home().join(".claude").join("projects");
    let proj_dir = root.map(|r| r.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>());
    let mut all: Vec<(Entry, bool)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut cache = cache().lock().unwrap();
    for d in std::fs::read_dir(&base).into_iter().flatten().flatten() {
        let dname = d.file_name().to_string_lossy().into_owned();
        for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let p = f.path();
            if p.extension().map(|e| e != "jsonl").unwrap_or(true) { continue; }
            let m = mtime_ms(&p);
            if now - m > 7.0 * 24.0 * HOUR { continue; }
            let size = f.metadata().map(|x| x.len()).unwrap_or(0);
            let fresh = cache.get(&p).map(|c| c.0 == m && c.1 == size).unwrap_or(false);
            if !fresh { let entries = parse_file(&p); cache.insert(p.clone(), (m, size, entries)); }
            for e in &cache[&p].2 {
                if e.key != ":" && !seen.insert(e.key.clone()) { continue; } // streamed messages are logged more than once
                all.push((e.clone(), Some(&dname) == proj_dir.as_ref()));
            }
        }
    }
    drop(cache);
    all.sort_by(|a, b| a.0.t.partial_cmp(&b.0.t).unwrap_or(std::cmp::Ordering::Equal));

    let start_of_day = Local::now().date_naive().and_hms_opt(0, 0, 0).and_then(|d| Local.from_local_datetime(&d).earliest()).map(|d| d.timestamp_millis() as f64).unwrap_or(now);
    let (mut today, mut week, mut project) = (Tok::default(), Tok::default(), Tok::default());
    // 5-hour blocks: a block starts at the top of the hour of its first message and lasts 5 hours.
    let mut block: Option<(Tok, f64)> = None;
    let mut peak_block = 0f64;
    let mut per_day: HashMap<String, f64> = HashMap::new();
    for (e, mine) in &all {
        let day = Local.timestamp_millis_opt(e.t as i64).earliest().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
        *per_day.entry(day).or_default() += e.input + e.output + e.cache_create;
        if block.map(|(_, s)| e.t >= s + 5.0 * HOUR).unwrap_or(true) {
            if let Some((b, _)) = block { peak_block = peak_block.max(b.bill()); }
            block = Some((Tok::default(), (e.t / HOUR).floor() * HOUR));
        }
        if let Some((b, _)) = block.as_mut() { b.add(e); }
        week.add(e);
        if e.t >= start_of_day { today.add(e); if *mine { project.add(e); } }
    }
    if let Some((b, _)) = block { peak_block = peak_block.max(b.bill()); }
    let block_json = match block { Some((b, s)) if s + 5.0 * HOUR > now => { let mut j = b.json(); j["start"] = json!(s); j["end"] = json!(s + 5.0 * HOUR); j }, _ => Value::Null };
    json!({
        "block": block_json, "today": today.json(), "week": week.json(), "project": project.json(), "limits": read_limits(),
        "peakBlock": peak_block, "peakDay": per_day.values().cloned().fold(0.0, f64::max), "now": now
    })
}
