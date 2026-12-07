import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FileText, Folder, FolderOpen, ListChecks, Pencil, Plus, StickyNote, Trash2 } from 'lucide-react';
import { db, Doc, Col, useCol, useDoc, useSettings, localPref, setLocalPref } from '../lib/sync';
import { useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { todayStr } from '../lib/dates';
import { Empty, NameImageDialog, Tile, useIsMobile, useSortable } from '../components/ui';
import { TaskBoard, SortToggle } from './Tasks';
import { NoteCanvas } from '../canvas/NoteCanvas';

const byOrder = (a: Doc, b: Doc) => (a.order ?? a.createdAt ?? 0) - (b.order ?? b.createdAt ?? 0);

export function NotesPage({ route }: { route: string[] }) {
  if (route[0] === 'p' && route[1]) return <ProjectView projectId={route[1]} />;
  if (route[0] === 'f' && route[1]) return <FolderView folderId={route[1]} noteId={route[2]} />;
  return <ProjectsGrid />;
}

function ProjectsGrid() {
  const t = useT();
  const projects = useCol('projects');
  const folders = useCol('folders');
  const tasks = useCol('tasks');
  const [dialog, setDialog] = useState<Doc | 'new' | null>(null);
  const ids = [...projects].sort(byOrder).map((p) => p.id);
  const sort = useSortable(ids, (next) => next.forEach((id, i) => db.get('projects', id)?.order !== i + 1 && db.put('projects', { id, order: i + 1 })));
  const sorted = sort.order.map((id) => projects.find((p) => p.id === id)!).filter(Boolean);
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('notes')}</h1>
        <div className="spacer" />
        <button className="btn primary new-task-btn" onClick={() => setDialog('new')} title={t('newProject')} aria-label={t('newProject')}>
          <Plus /> <span className="new-task-label">{t('newProject')}</span>
        </button>
      </header>
      <div className={'tile-grid scroll' + (sort.dragging ? ' is-sorting' : '')}>
        {sorted.map((p) => {
          const nf = folders.filter((f) => f.projectId === p.id).length;
          const nt = tasks.filter((x) => x.projectId === p.id && !x.done).length;
          return (
            <Tile
              key={p.id}
              name={p.name}
              image={p.image}
              icon={FolderOpen}
              sub={
                <>
                  <span>
                    <Folder /> {nf}
                  </span>
                  <span>
                    <ListChecks /> {nt}
                  </span>
                </>
              }
              onClick={() => navigate('notes/p/' + p.id)}
              onEdit={() => setDialog(p)}
              sort={sort.itemProps(p.id)}
            />
          );
        })}
      </div>
      {!sorted.length && <Empty>{t('emptyProjects')}</Empty>}
      {dialog && (
        <NameImageDialog
          title={dialog === 'new' ? t('newProject') : t('edit')}
          initialName={dialog === 'new' ? '' : dialog.name}
          initialImage={dialog === 'new' ? null : dialog.image}
          onClose={() => setDialog(null)}
          onDelete={dialog === 'new' ? undefined : () => (deleteProject(dialog.id), setDialog(null))}
          onSave={(name, image) => {
            if (dialog === 'new') {
              const p = db.create('projects', { name, image, order: Date.now() });
              navigate('notes/p/' + p.id);
            } else db.put('projects', { id: dialog.id, name, image });
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}

function deleteProject(id: string) {
  const patches: { col: Col; patch: any }[] = [{ col: 'projects', patch: { id, deleted: true } }];
  for (const f of db.list('folders').filter((f) => f.projectId === id)) patches.push(...folderDeletion(f.id));
  for (const x of db.list('tasks').filter((x) => x.projectId === id)) patches.push({ col: 'tasks', patch: { id: x.id, deleted: true } });
  db.putMany(patches);
}

function folderDeletion(folderId: string) {
  const patches: { col: Col; patch: any }[] = [{ col: 'folders', patch: { id: folderId, deleted: true } }];
  for (const n of db.list('notes').filter((n) => n.folderId === folderId)) patches.push(...noteDeletion(n.id));
  return patches;
}

function noteDeletion(noteId: string): { col: Col; patch: any }[] {
  return [
    { col: 'notes', patch: { id: noteId, deleted: true } },
    ...db
      .list('items')
      .filter((i) => i.noteId === noteId)
      .map((i) => ({ col: 'items' as Col, patch: { id: i.id, deleted: true } })),
  ];
}

/** Quick plain-text note of a project (a scratch "note.txt"): saved as you type, can be cleared at any time. */
function QuickNote({ project }: { project: Doc }) {
  const t = useT();
  const [text, setText] = useState<string>(project.quickNote || '');
  const focused = useRef(false);
  const timer = useRef<any>(null);
  useEffect(() => {
    if (!focused.current) setText(project.quickNote || '');
  }, [project.quickNote]);
  const save = (v: string) => {
    clearTimeout(timer.current);
    if (v !== (project.quickNote || '')) db.put('projects', { id: project.id, quickNote: v });
  };
  return (
    <section className="quick-note card">
      <header className="row gap center">
        <h3 className="card-title">
          <StickyNote /> {t('quickNote')}
        </h3>
        <span className="quick-note-file">nota.txt</span>
        <div className="spacer" />
        {text && (
          <button
            className="icon-btn tiny"
            title={t('delete')}
            onClick={() => {
              if (!confirm(t('confirmDelete'))) return;
              setText('');
              save('');
            }}
          >
            <Trash2 />
          </button>
        )}
      </header>
      <textarea
        className="quick-note-text"
        value={text}
        placeholder={t('quickNotePlaceholder')}
        spellCheck={false}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          save(text);
        }}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => save(v), 800);
        }}
      />
    </section>
  );
}

function ProjectView({ projectId }: { projectId: string }) {
  const t = useT();
  const project = useDoc('projects', projectId);
  const folders = useCol('folders');
  const notes = useCol('notes');
  const { taskSort } = useSettings();
  const [dialog, setDialog] = useState<Doc | 'new' | 'project' | null>(null);
  const folderIds = folders.filter((f) => f.projectId === projectId).sort(byOrder).map((f) => f.id);
  const sort = useSortable(folderIds, (next) => next.forEach((id, i) => db.get('folders', id)?.order !== i + 1 && db.put('folders', { id, order: i + 1 })));
  if (!project) return <Empty>…</Empty>;
  const mine = sort.order.map((id) => folders.find((f) => f.id === id)!).filter(Boolean);
  return (
    <div className="page project-view">
      <header className="page-head">
        <button className="icon-btn" onClick={() => navigate('notes')} title={t('back')}>
          <ArrowLeft />
        </button>
        {project.image && <span className="head-thumb" style={{ backgroundImage: `url(${project.image})` }} />}
        <h1 className="ellipsis">{project.name}</h1>
        <button className="icon-btn" onClick={() => setDialog('project')}>
          <Pencil />
        </button>
      </header>
      <div className="split">
        <div className="split-left">
          <section className="split-tasks card">
            <header className="row gap center">
              <h3 className="card-title">{t('tasks')}</h3>
              <div className="spacer" />
              <SortToggle />
            </header>
            <div className="scroll">
              <TaskBoard boxes={[projectId]} mode={taskSort} showDone={true} titles={false} />
            </div>
          </section>
          <QuickNote project={project} />
        </div>
        <section className="split-folders">
          <header className="row gap center">
            <h3 className="card-title">{t('folders')}</h3>
            <div className="spacer" />
            <button className="btn primary new-task-btn" onClick={() => setDialog('new')} title={t('newFolder')} aria-label={t('newFolder')}>
              <Plus /> <span className="new-task-label">{t('newFolder')}</span>
            </button>
          </header>
          <div className={'tile-grid scroll' + (sort.dragging ? ' is-sorting' : '')}>
            {mine.map((f) => (
              <Tile
                key={f.id}
                name={f.name}
                image={f.image}
                sub={
                  <span>
                    <FileText /> {notes.filter((n) => n.folderId === f.id).length}
                  </span>
                }
                onClick={() => navigate('notes/f/' + f.id)}
                onEdit={() => setDialog(f)}
                sort={sort.itemProps(f.id)}
              />
            ))}
          </div>
        </section>
      </div>
      {dialog === 'project' && (
        <NameImageDialog
          title={t('edit')}
          initialName={project.name}
          initialImage={project.image}
          onClose={() => setDialog(null)}
          onDelete={() => {
            deleteProject(project.id);
            navigate('notes');
          }}
          onSave={(name, image) => {
            db.put('projects', { id: project.id, name, image });
            setDialog(null);
          }}
        />
      )}
      {dialog && dialog !== 'project' && (
        <NameImageDialog
          title={dialog === 'new' ? t('newFolder') : t('edit')}
          initialName={dialog === 'new' ? '' : dialog.name}
          initialImage={dialog === 'new' ? null : dialog.image}
          onClose={() => setDialog(null)}
          onDelete={dialog === 'new' ? undefined : () => (db.putMany(folderDeletion(dialog.id)), setDialog(null))}
          onSave={(name, image) => {
            if (dialog === 'new') db.create('folders', { projectId, name, image, order: Date.now() });
            else db.put('folders', { id: dialog.id, name, image });
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}

function FolderView({ folderId, noteId }: { folderId: string; noteId?: string }) {
  const t = useT();
  const folder = useDoc('folders', folderId);
  const project = useDoc('projects', folder?.projectId);
  const allNotes = useCol('notes');
  const mobile = useIsMobile();
  const notes = useMemo(() => allNotes.filter((n) => n.folderId === folderId).sort(byOrder), [allNotes, folderId]);
  const [width, setWidth] = useState(() => localPref('noteColWidth', 240));
  const [renaming, setRenaming] = useState<string | null>(null);
  const active = notes.find((n) => n.id === noteId) || notes[0];

  useEffect(() => {
    if (active && active.id !== noteId) history.replaceState(null, '', `#/notes/f/${folderId}/${active.id}`);
  }, [active?.id, noteId, folderId]);

  const addNote = () => {
    const n = db.create('notes', { folderId, title: `${t('untitled')} ${notes.length + 1}`, order: Date.now(), days: [todayStr()] });
    navigate(`notes/f/${folderId}/${n.id}`);
    setRenaming(n.id);
  };

  const dragRef = useRef<{ x: number; w: number } | null>(null);
  const onResizeDown = (e: React.PointerEvent) => {
    dragRef.current = { x: e.clientX, w: width };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    setWidth(Math.max(140, Math.min(520, dragRef.current.w + e.clientX - dragRef.current.x)));
  };
  const onResizeUp = () => {
    if (dragRef.current) setLocalPref('noteColWidth', width);
    dragRef.current = null;
  };

  if (!folder) return <Empty>…</Empty>;

  return (
    <div className="page notebook">
      <header className="nb-head">
        <button className="icon-btn" onClick={() => navigate('notes/p/' + folder.projectId)} title={t('back')}>
          <ArrowLeft />
        </button>
        <div className="crumbs ellipsis">
          <span className="link" onClick={() => navigate('notes/p/' + folder.projectId)}>
            {project?.name}
          </span>
          <span className="sep">/</span>
          <span>{folder.name}</span>
          {active && (
            <>
              <span className="sep">/</span>
              <span className="current">{active.title}</span>
            </>
          )}
        </div>
      </header>
      <div className="nb-body">
        <aside className="note-list" style={mobile ? undefined : { width }}>
          <div className="note-list-title">
            {t('notes')}
            <div className="spacer" />
            <button className="icon-btn tiny" onClick={addNote} title={t('newNote')}>
              <Plus />
            </button>
          </div>
          {mobile && (
            <button className="icon-btn" onClick={addNote} title={t('newNote')}>
              <Plus />
            </button>
          )}
          {notes.map((n) =>
            renaming === n.id ? (
              <input
                key={n.id}
                className="note-rename"
                autoFocus
                defaultValue={n.title}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => {
                  db.put('notes', { id: n.id, title: e.target.value.trim() || t('untitled') });
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <div
                key={n.id}
                className={'note-entry' + (active?.id === n.id ? ' active' : '')}
                onClick={() => navigate(`notes/f/${folderId}/${n.id}`)}
                onDoubleClick={() => setRenaming(n.id)}
              >
                <FileText />
                <span className="ellipsis">{n.title || t('untitled')}</span>
                <span className="note-actions">
                  <button
                    className="icon-btn tiny"
                    title={t('rename')}
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenaming(n.id);
                    }}
                  >
                    <Pencil />
                  </button>
                  <button
                    className="icon-btn tiny"
                    title={t('delete')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(t('confirmDelete'))) db.putMany(noteDeletion(n.id));
                    }}
                  >
                    <Trash2 />
                  </button>
                </span>
              </div>
            ),
          )}
          {!notes.length && <div className="empty small">{t('emptyNotes')}</div>}
        </aside>
        {!mobile && <div className="col-resizer" onPointerDown={onResizeDown} onPointerMove={onResizeMove} onPointerUp={onResizeUp} />}
        <section className="canvas-host">
          {active ? (
            <NoteCanvas key={active.id} noteId={active.id} />
          ) : (
            <Empty>
              <button className="btn primary" onClick={addNote}>
                <Plus /> {t('newNote')}
              </button>
            </Empty>
          )}
        </section>
      </div>
    </div>
  );
}
