import { useEffect, useRef, useState } from 'react';
import { Save, Trash2, X, Loader2 } from 'lucide-react';
import { loadNoteBody } from '../../storage/notes';
import type { NoteSummary } from '../../storage/notes';

/** Extended editing note — NoteSummary plus the full body text. */
export interface EditingNote extends NoteSummary {
  body: string;
}

interface NotesEditorProps {
  note: EditingNote;
  isNew: boolean;
  isDirty: boolean;
  onTitleChange: (title: string) => void;
  onBodyChange: (body: string) => void;
  onTagsChange: (tags: string[]) => void;
  onRelatedRecordsChange: (records: string[]) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
  workspacePath: string;
  matterIds: string[];
  isSaving?: boolean;
}

export function NotesEditor({
  note, isNew, isDirty,
  onTitleChange, onBodyChange, onTagsChange, onRelatedRecordsChange,
  onSave, onDelete, onClose,
  workspacePath, matterIds, isSaving,
}: NotesEditorProps) {
  const [loading, setLoading] = useState(false);
  const [body, setBody] = useState(note.body || '');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Load full body for existing notes
  useEffect(() => {
    if (!isNew && note.path) {
      setLoading(true);
      loadNoteBody(workspacePath, note.path).then(fullBody => {
        setBody(fullBody || '');
        onBodyChange(fullBody || '');
        setLoading(false);
      }).catch(() => {
        setLoading(false);
      });
    } else {
      setBody('');
    }
  }, [note.path, isNew, workspacePath, onBodyChange]);

  // Keep local body in sync when parent changes it (e.g. new note creation)
  useEffect(() => {
    if (isNew) {
      setBody(note.body || '');
    }
  }, [note.body, isNew]);

  // Simple Markdown toolbar actions that insert syntax around selection
  const insertMarkdown = (prefix: string, suffix: string = '') => {
    const ta = textareaRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = body.substring(start, end);
    const newText = body.substring(0, start) + prefix + selected + suffix + body.substring(end);
    setBody(newText);
    onBodyChange(newText);
    // Restore selection
    setTimeout(() => {
      ta.focus();
      ta.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }, 0);
  };

  const ToolbarButton = ({ label, title, prefix, suffix = '' }: { label: string; title: string; prefix: string; suffix?: string }) => (
    <button
      title={title}
      className="notes-toolbar-btn"
      onClick={() => insertMarkdown(prefix, suffix)}
    >
      {label}
    </button>
  );

  const handleBodyChange = (newBody: string) => {
    setBody(newBody);
    onBodyChange(newBody);
  };

  return (
    <div className="notes-editor-panel">
      <div className="notes-editor-header">
        <input
          className="notes-editor-title-input"
          placeholder="笔记标题..."
          value={note.title || ''}
          onChange={e => onTitleChange(e.target.value)}
        />
        <div className="notes-editor-actions">
          {isSaving && <span style={{ fontSize: 11, color: 'var(--apple-blue)', display: 'flex', alignItems: 'center' }}>保存中...</span>}
          {!isSaving && isDirty && <span style={{ fontSize: 11, color: 'var(--glass-muted)', display: 'flex', alignItems: 'center' }}>未保存</span>}
          <button
            onClick={onSave}
            disabled={!note.title?.trim() || isSaving}
            style={{
              background: isDirty ? 'var(--apple-blue)' : 'transparent',
              color: isDirty ? 'white' : 'var(--glass-muted)',
              border: isDirty ? 'none' : '1px solid var(--glass-line)',
              borderRadius: 6, padding: '6px 12px', cursor: isSaving ? 'not-allowed' : 'pointer',
              display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 500,
              fontFamily: 'var(--sans)',
              opacity: isSaving ? 0.6 : 1,
            }}
          >
            <Save size={14} /> {isSaving ? '保存中...' : '保存'}
          </button>
          {!isNew && (
            <button
              onClick={onDelete}
              style={{
                background: 'transparent', color: 'var(--glass-danger)', border: '1px solid var(--glass-line)',
                borderRadius: 6, padding: '6px 10px', cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 4, fontSize: 12,
                fontFamily: 'var(--sans)',
              }}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            onClick={onClose}
            style={{
              background: 'transparent', border: 'none', cursor: 'pointer', padding: 4,
              color: 'var(--glass-muted)',
            }}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="notes-editor-meta">
        <span>标签：</span>
        <input
          type="text"
          placeholder="逗号分隔，如：庭审,证据,答辩"
          value={(note.tags || []).join(', ')}
          onChange={e => {
            const tags = e.target.value.split(',').map(t => t.trim()).filter(Boolean);
            onTagsChange(tags);
          }}
          style={{ flex: 1 }}
        />
        <span>关联案件：</span>
        <select
          value={note.relatedRecords?.[0] || ''}
          onChange={e => {
            onRelatedRecordsChange(e.target.value ? [e.target.value] : []);
          }}
        >
          <option value="">无</option>
          {matterIds.map(id => (
            <option key={id} value={id}>{id}</option>
          ))}
        </select>
      </div>

      {/* Simple Markdown toolbar */}
      <div style={{
        display: 'flex', gap: 4, padding: '8px 16px', flexWrap: 'wrap',
        borderBottom: '1px solid var(--glass-line)',
        background: 'rgba(255,255,255,0.4)',
      }}>
        <ToolbarButton label="H1" title="一级标题" prefix="# " />
        <ToolbarButton label="H2" title="二级标题" prefix="## " />
        <ToolbarButton label="H3" title="三级标题" prefix="### " />
        <ToolbarButton label="B" title="加粗" prefix="**" suffix="**" />
        <ToolbarButton label="I" title="斜体" prefix="*" suffix="*" />
        <ToolbarButton label="~~" title="删除线" prefix="~~" suffix="~~" />
        <ToolbarButton label="·" title="无序列表" prefix="- " />
        <ToolbarButton label="1." title="有序列表" prefix="1. " />
        <ToolbarButton label="〉" title="引用" prefix="> " />
        <ToolbarButton label="`" title="代码" prefix="`" suffix="`" />
        <ToolbarButton label="---" title="分割线" prefix={"\n---\n"} />
        <ToolbarButton label="[link](url)" title="链接" prefix="[" suffix="](url)" />
      </div>

      <div className="notes-editor-body">
        {loading ? (
          <div className="notes-empty">
            <Loader2 size={24} style={{ opacity: 0.5 }} />
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            value={body}
            onChange={e => handleBodyChange(e.target.value)}
            placeholder={"开始写笔记...\n\n支持 Markdown 语法：\n# 标题\n**加粗** *斜体*\n- 列表项\n> 引用"}
            style={{
              width: '100%', height: '100%', border: 'none', background: 'none',
              resize: 'none', outline: 'none', fontSize: 14, lineHeight: 1.7,
              color: 'var(--glass-ink)', fontFamily: 'var(--sans), monospace',
              padding: 0,
            }}
            onKeyDown={e => {
              // Tab key inserts spaces
              if (e.key === 'Tab') {
                e.preventDefault();
                const ta = e.currentTarget;
                const start = ta.selectionStart;
                const newBody = body.substring(0, start) + '  ' + body.substring(ta.selectionEnd);
                handleBodyChange(newBody);
                setTimeout(() => { ta.selectionStart = ta.selectionEnd = start + 2; }, 0);
              }
              // Cmd/Ctrl+S to save
              if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                e.preventDefault();
                onSave();
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
