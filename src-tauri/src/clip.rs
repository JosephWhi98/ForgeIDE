// What a terminal should type for a paste that is not plain text. Copied files (Explorer, Finder) become their paths.
// A copied picture (a screenshot, "Copy image" in a browser) is saved as a PNG in the temp folder and becomes that
// file's path, which is how Claude takes an image in a terminal. Plain text is left to the page.
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

fn paste_dir() -> PathBuf { std::env::temp_dir().join("forge-paste") }

/// Pictures saved for earlier pastes are only needed while the message they were pasted into is being written.
fn drop_old(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age > Duration::from_secs(24 * 3600));
        if old { let _ = std::fs::remove_file(e.path()); }
    }
}

fn save_png(img: &arboard::ImageData) -> Result<PathBuf, String> {
    let dir = paste_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    drop_old(&dir);
    let mut bytes = img.bytes.to_vec();
    // Some programs put a bitmap on the clipboard with every alpha byte at zero, meaning "no alpha", not "invisible".
    if bytes.chunks_exact(4).all(|p| p[3] == 0) { for p in bytes.chunks_exact_mut(4) { p[3] = 255; } }
    let ms = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let path = dir.join(format!("pasted-{ms}.png"));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut enc = png::Encoder::new(std::io::BufWriter::new(file), img.width as u32, img.height as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut w = enc.write_header().map_err(|e| e.to_string())?;
    w.write_image_data(&bytes).map_err(|e| e.to_string())?;
    w.finish().map_err(|e| e.to_string())?;
    Ok(path)
}

/// Paths to paste for what is on the clipboard: the copied files, else (unless there is text to paste instead, as when
/// a spreadsheet copies cells as both text and a picture) the copied picture saved to a file. Empty when neither.
#[tauri::command(async)]
pub fn clip_paths(have_text: bool) -> Vec<String> {
    let Ok(mut cb) = arboard::Clipboard::new() else { return Vec::new() };
    let files: Vec<String> = cb.get().file_list().unwrap_or_default().iter().map(|p| p.to_string_lossy().into_owned()).collect();
    if !files.is_empty() || have_text { return files; }
    match cb.get_image() {
        Ok(img) if img.width > 0 && img.height > 0 => save_png(&img).map(|p| vec![p.to_string_lossy().into_owned()]).unwrap_or_default(),
        _ => Vec::new(),
    }
}
