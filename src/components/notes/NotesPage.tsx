import { useState, useEffect, useCallback } from 'react';
import { NotesSidebar } from './NotesSidebar';
import { NotesList } from './NotesList';
import { NotesEditor } from './NotesEditor';
import type { EditingNote } from './NotesEditor';
import type { NoteSummary } from '../../storage/notes';
import { listNotes, saveNote, updateNote, deleteNote, searchNotes } from '../../storage/notes';
import type { AISettings, RecordSummary } from '../../domain';
import './notes.css';

export interface NotesPageProps {
  aiSettings: AISettings | null;
  workspacePath: string;
  allRecords: RecordSummary[];
}

export type FolderKey = 'all' | 'recent' | string; // string = matter ID

export function NotesPage({ aiSettings: _aiSettings, workspacePath, allRecords }: NotesPageProps) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [activeFolder, setActiveFolder] = useState<FolderKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingNote, setEditingNote] = useState<EditingNote | null>(null);
  const [isNewNote, setIsNewNote] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Extract matter IDs from allRecords for the dropdown
  const matterIds = allRecords
    .filter(r => r.module === 'litigation' || r.module === 'non_litigation')
    .map(r => r.id)
    .filter((id, i, arr) => arr.indexOf(id) === i);

  const loadNotes = useCallback(async () => {
    const result = await listNotes(workspacePath);
    setNotes(result);
  }, [workspacePath]);

  useEffect(() => { loadNotes(); }, [loadNotes]);

  // Search
  useEffect(() => {
    if (!searchQuery.trim()) { loadNotes(); return; }
    const timer = setTimeout(async () => {
      const results = await searchNotes(workspacePath, searchQuery);
      setNotes(results);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, workspacePath, loadNotes]);

  const handleCreateNote = async () => {
    setEditingNote({
      id: '',
      title: '',
      body: '',
      bodyPreview: '',
      tags: [],
      relatedRecords: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      path: '',
    });
    setIsNewNote(true);
    setIsDirty(false);
  };

  const handleSelectNote = async (note: NoteSummary) => {
    if (isDirty && editingNote) {
      await handleSave();
    }
    setSelectedNoteId(note.id);
    const editing: EditingNote = {
      ...note,
      body: note.bodyPreview, // placeholder until full body loads
    };
    setEditingNote(editing);
    setIsNewNote(false);
    setIsDirty(false);
  };

  const handleSave = async () => {
    if (!editingNote || !editingNote.title.trim()) return;
    setIsSaving(true);
    try {
    const relatedRecordId = editingNote.relatedRecords[0];
    const relatedRecord = relatedRecordId ? allRecords.find(r => r.id === relatedRecordId) : undefined;
    const relatedModule = relatedRecord ? (relatedRecord.module as string) : undefined;
    if (isNewNote) {
      await saveNote(
        workspacePath,
        editingNote.title,
        editingNote.body,
        editingNote.tags,
        relatedRecordId || undefined,
        relatedModule,
      );
    } else {
      await updateNote(
        workspacePath,
        editingNote.path,
        editingNote.title,
        editingNote.body,
        editingNote.tags,
        relatedRecordId || undefined,
        relatedModule,
      );
    }
    setIsDirty(false);
    setIsNewNote(false);
    await loadNotes();
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingNote || isNewNote) return;
    if (!window.confirm('确定要删除这条笔记吗？')) return;
    await deleteNote(workspacePath, editingNote.path);
    setEditingNote(null);
    setSelectedNoteId(null);
    setIsDirty(false);
    await loadNotes();
  };

  const handleEditorChange = (body: string) => {
    if (!editingNote) return;
    setEditingNote({ ...editingNote, body });
    setIsDirty(true);
  };

  const handleTitleChange = (title: string) => {
    if (!editingNote) return;
    setEditingNote({ ...editingNote, title });
    setIsDirty(true);
  };

  const handleTagsChange = (tags: string[]) => {
    if (!editingNote) return;
    setEditingNote({ ...editingNote, tags });
    setIsDirty(true);
  };

  const handleRelatedRecordsChange = (records: string[]) => {
    if (!editingNote) return;
    setEditingNote({ ...editingNote, relatedRecords: records });
    setIsDirty(true);
  };

  const filteredNotes = notes.filter(n => {
    if (activeFolder === 'all') return true;
    if (activeFolder === 'recent') {
      const week = Date.now() - 7 * 24 * 60 * 60 * 1000;
      return new Date(n.updatedAt).getTime() > week;
    }
    return n.relatedRecords?.includes(activeFolder);
  });

  return (
    <div className="notes-page">
      <NotesSidebar
        activeFolder={activeFolder}
        onFolderChange={(f) => { setActiveFolder(f); setSelectedNoteId(null); setEditingNote(null); }}
        notes={notes}
      />
      <NotesList
        notes={filteredNotes}
        selectedNoteId={selectedNoteId}
        onSelectNote={handleSelectNote}
        onSearchChange={setSearchQuery}
        searchQuery={searchQuery}
        onCreateNote={handleCreateNote}
      />
      {editingNote ? (
        <NotesEditor
          note={editingNote}
          isNew={isNewNote}
          isDirty={isDirty}
          onTitleChange={handleTitleChange}
          onBodyChange={handleEditorChange}
          onTagsChange={handleTagsChange}
          onRelatedRecordsChange={handleRelatedRecordsChange}
          onSave={handleSave}
          onDelete={handleDelete}
          onClose={async () => { if (isDirty) await handleSave(); setEditingNote(null); setSelectedNoteId(null); setIsDirty(false); }}
          workspacePath={workspacePath}
          matterIds={matterIds}
          isSaving={isSaving}
        />
      ) : (
        <div className="notes-editor-panel">
          <div className="notes-empty">
            <svg className="notes-empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
            <h3>选择一条笔记开始编辑</h3>
            <p>或点击左上角"新建"创建一条新笔记</p>
          </div>
        </div>
      )}
    </div>
  );
}
