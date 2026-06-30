import { Folder, FileText, Clock } from 'lucide-react';
import type { NoteSummary } from '../../storage/notes';
import type { FolderKey } from './NotesPage';

interface NotesSidebarProps {
  activeFolder: FolderKey;
  onFolderChange: (f: FolderKey) => void;
  notes: NoteSummary[];
}

export function NotesSidebar({ activeFolder, onFolderChange, notes }: NotesSidebarProps) {
  // Aggregate unique matter folders from notes
  const matterFolders = new Map<string, number>(); // matterId -> count
  notes.forEach(n => {
    if (n.relatedRecords) {
      n.relatedRecords.forEach(id => {
        matterFolders.set(id, (matterFolders.get(id) || 0) + 1);
      });
    }
  });

  return (
    <div className="notes-sidebar">
      <div className="notes-sidebar-header">文件夹</div>
      <button
        className={`notes-folder-item ${activeFolder === 'all' ? 'active' : ''}`}
        onClick={() => onFolderChange('all')}
      >
        <FileText className="folder-icon" size={18} />
        全部笔记
        <span className="folder-badge">{notes.length}</span>
      </button>
      <button
        className={`notes-folder-item ${activeFolder === 'recent' ? 'active' : ''}`}
        onClick={() => onFolderChange('recent')}
      >
        <Clock className="folder-icon" size={18} />
        最近一周
      </button>

      {matterFolders.size > 0 && (
        <>
          <div className="notes-sidebar-header" style={{ marginTop: 8 }}>关联案件</div>
          {Array.from(matterFolders.entries()).map(([matterId, count]) => (
            <button
              key={matterId}
              className={`notes-folder-item ${activeFolder === matterId ? 'active' : ''}`}
              onClick={() => onFolderChange(matterId)}
            >
              <Folder className="folder-icon" size={18} />
              {matterId}
              <span className="folder-badge">{count}</span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}
