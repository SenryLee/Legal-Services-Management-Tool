import { Search, Plus, StickyNote } from 'lucide-react';
import type { NoteSummary } from '../../storage/notes';

interface NotesListProps {
  notes: NoteSummary[];
  selectedNoteId: string | null;
  onSelectNote: (note: NoteSummary) => void;
  onSearchChange: (q: string) => void;
  searchQuery: string;
  onCreateNote: () => void;
}

export function NotesList({ notes, selectedNoteId, onSelectNote, onSearchChange, searchQuery, onCreateNote }: NotesListProps) {
  return (
    <div className="notes-list">
      <div className="notes-list-header">
        <div className="notes-list-title">笔记</div>
        <div className="notes-search">
          <Search size={16} color="var(--glass-muted)" />
          <input
            type="text"
            placeholder="搜索笔记..."
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
          />
        </div>
        <button className="notes-create-btn" onClick={onCreateNote}>
          <Plus size={16} />
          新建笔记
        </button>
      </div>

      <div className="notes-card-list">
        {notes.length === 0 ? (
          <div className="notes-empty" style={{ height: 'auto', padding: '40px 20px' }}>
            <StickyNote size={48} style={{ opacity: 0.2, color: 'var(--apple-blue)' }} />
            <p style={{ fontSize: 13 }}>{searchQuery ? '没有匹配的笔记' : '还没有笔记'}</p>
          </div>
        ) : (
          notes.map(note => (
            <div
              key={note.id}
              className={`note-card ${selectedNoteId === note.id ? 'selected' : ''}`}
              onClick={() => onSelectNote(note)}
            >
              <div className="note-card-title">{note.title || '无标题'}</div>
              <div className="note-card-preview">{note.bodyPreview || '空白笔记'}</div>
              <div className="note-card-meta">
                <span>{formatDate(note.updatedAt)}</span>
                {note.relatedRecords && note.relatedRecords.length > 0 && (
                  <span>· {note.relatedRecords[0]}{note.relatedRecords.length > 1 ? ` +${note.relatedRecords.length - 1}` : ''}</span>
                )}
              </div>
              {note.tags && note.tags.length > 0 && (
                <div className="note-card-tags">
                  {note.tags.slice(0, 3).map(tag => (
                    <span key={tag} className="note-tag">{tag}</span>
                  ))}
                  {note.tags.length > 3 && <span className="note-tag">+{note.tags.length - 3}</span>}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 86400000) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }
  if (diff < 604800000) {
    const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return days[d.getDay()];
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
