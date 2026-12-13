//! 跨文件操作中断时仅提示核对。工作区可由外部编辑，启动时不能自动回放旧写入。
use crate::workspace::{relative_path, safe_join_relative, stringify, write_json};
use crate::{AppResult, WorkspaceDiagnostic};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub struct Pending(PathBuf);

impl Pending {
    pub fn begin(root: &Path, action: &str, details: Value) -> AppResult<Self> {
        static SERIAL: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            ".legalbiz/recovery/{}-{}-{}.json",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%f"),
            std::process::id(),
            SERIAL.fetch_add(1, Ordering::Relaxed)
        );
        let path = safe_join_relative(root, &name)?;
        write_json(&path, &json!({"operation":action,"details":details}))?;
        Ok(Self(path))
    }

    // 清单清理失败时保留文件供下次诊断，不能把已提交的业务操作当作失败让用户重复执行。
    pub fn complete(self) {
        let _ = fs::remove_file(self.0);
    }
}

pub fn diagnostics(root: &Path) -> AppResult<Vec<WorkspaceDiagnostic>> {
    let dir = safe_join_relative(root, ".legalbiz/recovery")?;
    let mut result = Vec::new();
    if !dir.try_exists().map_err(stringify)? {
        return Ok(result);
    }
    for entry in fs::read_dir(dir).map_err(stringify)? {
        let entry = entry.map_err(stringify)?;
        let path = entry.path();
        if !entry.file_type().map_err(stringify)?.is_file()
            || path.extension().is_none_or(|ext| ext != "json")
        {
            continue;
        }
        let operation = fs::File::open(&path)
            .ok()
            .and_then(|f| serde_json::from_reader::<_, Value>(f).ok())
            .and_then(|data| data.get("operation")?.as_str().map(str::to_owned))
            .unwrap_or_else(|| "文件操作（清单无法读取）".into());
        result.push(WorkspaceDiagnostic{
            severity:"warning".into(), path:Some(relative_path(root,&path)),
            message:format!("「{}」可能中断。请根据清单核对原件、关联日程及回收目录。未自动覆盖任何文件。核对完毕后将此清单移出恢复目录，再重读 MD。",operation),
        });
    }
    result.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(result)
}
