// Solution explorer: parses .sln / .slnx and project files.
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
pub struct SolNode { id: String, kind: String, name: String, #[serde(skip_serializing_if = "Option::is_none")] path: Option<String>, children: Vec<SolNode> }

const SKIP: &[&str] = &[".git", "node_modules", "bin", "obj", ".vs", ".idea", "out", "dist", "build"];
const SOLUTION_FOLDER_GUID: &str = "2150E333-8FDC-42A3-9474-1A3956D46DE8";
fn s(p: &Path) -> String { p.to_string_lossy().into_owned() }
fn stem(p: &Path) -> String { p.file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default() }
fn is_proj(name: &str) -> bool { let l = name.to_lowercase(); [".csproj", ".fsproj", ".vbproj", ".vcxproj"].iter().any(|e| l.ends_with(e)) }
fn list(dir: &Path) -> Vec<(String, PathBuf, bool)> {
    std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| { let p = e.path(); (e.file_name().to_string_lossy().into_owned(), p.clone(), p.is_dir()) }).collect()).unwrap_or_default()
}
/// Joins a (possibly Windows-style, possibly ../-laden) relative path and tidies it.
fn join_rel(dir: &Path, rel: &str) -> PathBuf {
    let mut out = dir.to_path_buf();
    for seg in rel.replace('\\', "/").split('/') {
        match seg { "" | "." => {}, ".." => { out.pop(); }, x => out.push(x) }
    }
    out
}

// Shallowest solution file (depth <= 2). Prefers .slnx over .sln.
fn find_solution(root: &Path) -> Option<PathBuf> {
    let mut level = vec![root.to_path_buf()];
    for _ in 0..=2 {
        let (mut next, mut found) = (Vec::new(), Vec::new());
        for dir in &level {
            for (name, p, is_dir) in list(dir) {
                let l = name.to_lowercase();
                if !is_dir && (l.ends_with(".slnx") || l.ends_with(".sln")) { found.push(p); }
                else if is_dir && !SKIP.contains(&name.as_str()) && !name.starts_with('.') { next.push(p); }
            }
        }
        if !found.is_empty() {
            found.sort_by(|a, b| { let x = |p: &PathBuf| !s(p).to_lowercase().ends_with(".slnx"); x(a).cmp(&x(b)).then_with(|| a.cmp(b)) });
            return found.into_iter().next();
        }
        if next.is_empty() { break; }
        level = next;
    }
    None
}
fn find_projects(dir: &Path, d: usize, out: &mut Vec<PathBuf>) {
    for (name, p, is_dir) in list(dir) {
        if is_dir { if d < 3 && !SKIP.contains(&name.as_str()) && !name.starts_with('.') { find_projects(&p, d + 1, out); } }
        else if is_proj(&name) { out.push(p); }
    }
}
fn project_node(p: &Path) -> SolNode { SolNode { id: s(p), kind: "project".into(), name: stem(p), path: Some(s(p)), children: vec![] } }
fn attr(src: &str, name: &str) -> Option<String> { Regex::new(&format!(r#"\b{name}="([^"]*)""#)).ok()?.captures(src).map(|c| c[1].to_string()) }
fn sort_tree(n: &mut SolNode) {
    n.children.sort_by(|a, b| (b.kind == "folder").cmp(&(a.kind == "folder")).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    n.children.iter_mut().for_each(sort_tree);
}

fn parse_sln(text: &str, file: &Path) -> SolNode {
    let dir = file.parent().unwrap_or(Path::new("/"));
    let re = Regex::new(r#"(?m)^Project\("\{([0-9A-Fa-f-]+)\}"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"\{([0-9A-Fa-f-]+)\}""#).unwrap();
    let mut nodes: HashMap<String, SolNode> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for c in re.captures_iter(text) {
        let guid = c[4].to_uppercase();
        let node = if c[1].to_uppercase() == SOLUTION_FOLDER_GUID {
            SolNode { id: format!("slnfolder:{}", &c[4]), kind: "folder".into(), name: c[2].to_string(), path: None, children: vec![] }
        } else { SolNode { name: c[2].to_string(), ..project_node(&join_rel(dir, &c[3])) } };
        if nodes.insert(guid.clone(), node).is_none() { order.push(guid); }
    }
    // child guid -> parent guid
    let mut parent: HashMap<String, String> = HashMap::new();
    if let Some(sec) = Regex::new(r"(?s)GlobalSection\(NestedProjects\).*?EndGlobalSection").unwrap().find(text) {
        for c in Regex::new(r"\{([0-9A-Fa-f-]+)\}\s*=\s*\{([0-9A-Fa-f-]+)\}").unwrap().captures_iter(sec.as_str()) {
            let (ch, pa) = (c[1].to_uppercase(), c[2].to_uppercase());
            if nodes.contains_key(&ch) && nodes.contains_key(&pa) { parent.insert(ch, pa); }
        }
    }
    fn build(guid: &str, nodes: &HashMap<String, SolNode>, order: &[String], parent: &HashMap<String, String>, seen: &mut HashSet<String>) -> SolNode {
        let mut n = nodes[guid].clone();
        if !seen.insert(guid.to_string()) { return n; } // guards against a cyclic NestedProjects section
        for g in order { if parent.get(g).map(|p| p == guid).unwrap_or(false) { n.children.push(build(g, nodes, order, parent, seen)); } }
        n
    }
    let mut root = SolNode { id: s(file), kind: "solution".into(), name: stem(file), path: Some(s(file)), children: vec![] };
    let mut seen = HashSet::new();
    for g in &order { if !parent.contains_key(g) { root.children.push(build(g, &nodes, &order, &parent, &mut seen)); } }
    root
}

fn parse_slnx(text: &str, file: &Path) -> SolNode {
    let dir = file.parent().unwrap_or(Path::new("/"));
    // Collect (folder path, project) pairs first, then build the tree.
    let tag = Regex::new(r"<(/?)(Folder|Project)\b([^>]*?)(/?)>").unwrap();
    let mut cur = String::new();
    let mut items: Vec<(String, Option<SolNode>)> = Vec::new();
    for c in tag.captures_iter(text) {
        let (closing, name, attrs, self_closing) = (!c[1].is_empty(), &c[2], &c[3], !c[4].is_empty());
        if name == "Folder" {
            cur = if closing { String::new() } else { attr(attrs, "Name").unwrap_or_default() };
            if !closing { items.push((cur.clone(), None)); }
            if self_closing { cur = String::new(); }
        } else if !closing {
            if let Some(p) = attr(attrs, "Path") { items.push((cur.clone(), Some(project_node(&join_rel(dir, &p))))); }
        }
    }
    fn ensure<'a>(mut node: &'a mut SolNode, folder: &str) -> &'a mut SolNode {
        let mut key = String::from("/");
        for seg in folder.split('/').filter(|x| !x.is_empty()) {
            key.push_str(seg); key.push('/');
            let id = format!("slnxfolder:{key}");
            let idx = match node.children.iter().position(|c| c.id == id) {
                Some(i) => i,
                None => { node.children.push(SolNode { id, kind: "folder".into(), name: seg.into(), path: None, children: vec![] }); node.children.len() - 1 }
            };
            node = &mut node.children[idx];
        }
        node
    }
    let mut root = SolNode { id: s(file), kind: "solution".into(), name: stem(file), path: Some(s(file)), children: vec![] };
    for (folder, proj) in items { let f = ensure(&mut root, &folder); if let Some(p) = proj { f.children.push(p); } }
    root
}

#[tauri::command(async)]
pub fn solution_load(root: String) -> Value {
    let rootp = Path::new(&root);
    if let Some(file) = find_solution(rootp) {
        if let Ok(text) = std::fs::read_to_string(&file) {
            let mut tree = if s(&file).to_lowercase().ends_with(".slnx") { parse_slnx(&text, &file) } else { parse_sln(&text, &file) };
            sort_tree(&mut tree);
            return json!({ "file": s(&file), "tree": tree });
        }
    }
    let mut projects = Vec::new();
    find_projects(rootp, 0, &mut projects);
    if projects.is_empty() { return json!({ "tree": null }); }
    let mut tree = SolNode { id: format!("proj:{root}"), kind: "solution".into(), name: rootp.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default(), path: None, children: projects.iter().map(|p| project_node(p)).collect() };
    sort_tree(&mut tree);
    json!({ "tree": tree })
}

#[tauri::command(async)]
pub fn solution_project(path: String) -> Value {
    let Ok(x) = std::fs::read_to_string(&path) else { return json!({ "packages": [], "projects": [] }) };
    let dir = Path::new(&path).parent().unwrap_or(Path::new("/"));
    let first = |re: &str| Regex::new(re).unwrap().captures(&x).map(|c| c[1].to_string());
    let mut packages: Vec<(String, Option<String>)> = Vec::new();
    for c in Regex::new(r"<PackageReference\b([^>]*?)/?>").unwrap().captures_iter(&x) {
        if let Some(name) = attr(&c[1], "Include").or_else(|| attr(&c[1], "Update")) { packages.push((name, attr(&c[1], "Version"))); }
    }
    // Version given as a child element.
    for c in Regex::new(r#"<PackageReference\b[^>]*Include="([^"]+)"[^>]*>\s*<Version>([^<]+)<"#).unwrap().captures_iter(&x) {
        if let Some(p) = packages.iter_mut().find(|p| p.0 == c[1]) { if p.1.is_none() { p.1 = Some(c[2].to_string()); } }
    }
    let mut projects: Vec<(String, String)> = Vec::new();
    for c in Regex::new(r"<ProjectReference\b([^>]*?)/?>").unwrap().captures_iter(&x) {
        if let Some(rel) = attr(&c[1], "Include") { let p = join_rel(dir, &rel); projects.push((stem(&p), s(&p))); }
    }
    packages.sort(); projects.sort();
    json!({
        "tfm": first(r"<TargetFrameworks?>\s*([^<]+?)\s*<"), "outputType": first(r"<OutputType>\s*([^<]+?)\s*<"),
        "packages": packages.iter().map(|(n, v)| json!({ "name": n, "version": v })).collect::<Vec<_>>(),
        "projects": projects.iter().map(|(n, p)| json!({ "name": n, "path": p })).collect::<Vec<_>>()
    })
}
