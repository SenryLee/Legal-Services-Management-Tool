use std::path::{Path, PathBuf};

/// Ensure a path is contained within a case root or workspace root.
/// Reuses the safe_join pattern from litigation_organizer.rs.
pub fn path_containment_check(target: &Path, root: &Path) -> Result<PathBuf, String> {
    let canonical_target = target
        .canonicalize()
        .map_err(|e| format!("路径解析失败: {}", e))?;
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("根路径解析失败: {}", e))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(format!(
            "路径穿越拒绝: {} 不在 {} 内",
            target.display(),
            root.display()
        ));
    }
    Ok(canonical_target)
}

/// Never overwrite an existing file. Returns a unique path.
pub fn overwrite_guard(target: &Path) -> PathBuf {
    if !target.exists() {
        return target.to_path_buf();
    }
    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let ext = target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let parent = target.parent().unwrap_or(Path::new("."));
    for i in 1..100 {
        let candidate = parent.join(format!("{}-{}{}", stem, i, ext));
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!("{}-dup{}", stem, ext))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn path_containment_accepts_inside_and_rejects_outside() {
        let base = std::env::temp_dir().join(format!("legalbiz-safety-{}", std::process::id()));
        let root = base.join("workspace");
        let inside = root.join("sub/file.txt");
        let outside = base.join("outside.txt");
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(&inside, "ok").unwrap();
        fs::write(&outside, "no").unwrap();
        assert!(path_containment_check(&inside, &root).is_ok());
        assert!(path_containment_check(&outside, &root).is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
