import { useMemo, useState } from 'react';
import { Calendar, Check, GripVertical, Plus, ArrowUpDown } from 'lucide-react';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  useDroppable,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { db, Doc, useCol, useSettings, saveSettings, localPref, setLocalPref } from '../lib/sync';
import { useT } from '../lib/i18n';
import { fmtDate, todayStr, taskState, daysBetween } from '../lib/dates';
import { Modal } from '../components/ui';
import { navigate } from '../lib/router';

const orderOf = (x: Doc) => (typeof x.order === 'number' ? x.order : x.createdAt || 0);

export function sortTasks(list: Doc[], mode: 'date' | 'custom') {
  const open = list.filter((x) => !x.done);
  const done = list.filter((x) => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  if (mode === 'date') {
    open.sort((a, b) => {
      if (a.due && b.due) return a.due.localeCompare(b.due) || (a.dueTime || '99').localeCompare(b.dueTime || '99');
      if (a.due) return -1;
      if (b.due) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
  } else open.sort((a, b) => orderOf(a) - orderOf(b));
  return { open, done };
}

export function toggleTask(task: Doc) {
  db.put('tasks', { id: task.id, done: !task.done, doneAt: task.done ? null : Date.now() });
}

export function DueChip({ task }: { task: Doc }) {
  const t = useT();
  if (!task.due) return null;
  const today = todayStr();
  const st = taskState(task, today);
  const diff = daysBetween(today, task.due);
  const cls = task.done ? (st === 'late' ? 'late-done' : 'ok') : st === 'missed' ? 'late' : diff === 0 ? 'today' : diff <= 2 ? 'soon' : '';
  const label = diff === 0 && !task.done ? t('today') : fmtDate(task.due, t.locale);
  return (
    <span className={'due-chip ' + cls}>
      <Calendar /> {label}
      {task.dueTime ? ' ' + task.dueTime : ''}
    </span>
  );
}

export function TaskRow({ task, projectName, handle }: { task: Doc; projectName?: string; handle?: React.ReactNode }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className={'task-row' + (task.done ? ' done' : '')}>
      {handle}
      <button className={'check' + (task.done ? ' on' : '')} onClick={() => toggleTask(task)} aria-label="done">
        {task.done && <Check />}
      </button>
      <div className="task-main" onClick={() => setEditing(true)}>
        <div className="task-title">{task.title}</div>
        <div className="task-meta">
          <DueChip task={task} />
          {projectName && <span className="muted small">{projectName}</span>}
        </div>
      </div>
      {editing && <TaskDialog task={task} onClose={() => setEditing(false)} />}
    </div>
  );
}

export function TaskDialog({ task, onClose, defaults }: { task?: Doc; onClose: () => void; defaults?: Partial<Doc> }) {
  const t = useT();
  const projects = useCol('projects');
  const [title, setTitle] = useState(task?.title || '');
  const [projectId, setProjectId] = useState<string>(task?.projectId ?? defaults?.projectId ?? '');
  const [due, setDue] = useState<string>(task?.due ?? defaults?.due ?? '');
  const [dueTime, setDueTime] = useState<string>(task?.dueTime || '');
  const save = () => {
    if (!title.trim()) return;
    const fields = { title: title.trim(), projectId: projectId || null, due: due || null, dueTime: due && dueTime ? dueTime : null };
    if (task) db.put('tasks', { id: task.id, ...fields });
    else db.create('tasks', { ...fields, done: false, order: Date.now() });
    onClose();
  };
  return (
    <Modal title={task ? t('edit') : t('newTask')} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input autoFocus placeholder={t('taskTitle')} value={title} onChange={(e) => setTitle(e.target.value)} />
        <label>
          <span>{t('project')}</span>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{t('noProject')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className="row gap">
          <label className="grow">
            <span>{t('due')}</span>
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <label>
            <span>{t('time')}</span>
            <input type="time" value={dueTime} disabled={!due} onChange={(e) => setDueTime(e.target.value)} />
          </label>
        </div>
        <div className="row end gap">
          {task && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: 'auto' }}
              onClick={() => {
                if (confirm(t('confirmDelete'))) {
                  db.remove('tasks', task.id);
                  onClose();
                }
              }}
            >
              {t('delete')}
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('cancel')}
          </button>
          <button className="btn primary">{t('save')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function QuickAdd({ projectId }: { projectId: string | null }) {
  const t = useT();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  return (
    <form
      className="quick-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim()) return;
        db.create('tasks', { title: title.trim(), projectId, due: due || null, done: false, order: Date.now() });
        setTitle('');
        setDue('');
      }}
    >
      <input placeholder={t('addTask')} value={title} onChange={(e) => setTitle(e.target.value)} />
      <input type="date" value={due} onChange={(e) => setDue(e.target.value)} title={t('due')} className={due ? '' : 'date-empty'} />
      <button className="btn" disabled={!title.trim()} title={t('addTask')}>
        <Plus />
      </button>
    </form>
  );
}

function SortableTask({ task, projectName, enabled }: { task: Doc; projectName?: string; enabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, disabled: !enabled });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1, zIndex: isDragging ? 5 : undefined, position: 'relative' as const };
  return (
    <div ref={setNodeRef} style={style}>
      <TaskRow
        task={task}
        projectName={projectName}
        handle={
          enabled ? (
            <span className="drag-handle" {...attributes} {...listeners}>
              <GripVertical size={15} />
            </span>
          ) : undefined
        }
      />
    </div>
  );
}

function TaskBox({ boxId, title, image, tasks, mode, showDone, onTitleClick }: { boxId: string; title?: string; image?: string | null; tasks: Doc[]; mode: 'date' | 'custom'; showDone: boolean; onTitleClick?: () => void }) {
  const t = useT();
  const { open, done } = sortTasks(tasks, mode);
  const { setNodeRef, isOver } = useDroppable({ id: 'box:' + boxId });
  return (
    <section ref={setNodeRef} className={'task-box card' + (isOver ? ' over' : '')}>
      {image && title !== undefined && <div className="task-box-cover" style={{ backgroundImage: `url(${image})` }} onClick={onTitleClick} />}
      {title !== undefined && (
        <header className="task-box-head">
          <h3 className={onTitleClick ? 'link' : ''} onClick={onTitleClick}>
            {title}
          </h3>
          <span className="count">{open.length}</span>
        </header>
      )}
      <QuickAdd projectId={boxId || null} />
      <SortableContext items={open.map((x) => x.id)} strategy={verticalListSortingStrategy}>
        <div className="task-list">
          {open.map((x) => (
            <SortableTask key={x.id} task={x} enabled={mode === 'custom'} />
          ))}
          {!open.length && <div className="empty small">{t('emptyTasks')}</div>}
        </div>
      </SortableContext>
      {showDone && done.length > 0 && (
        <div className="task-list done-list">
          {done.map((x) => (
            <TaskRow key={x.id} task={x} />
          ))}
        </div>
      )}
    </section>
  );
}

/** One or more task boxes with drag & drop between them. Box id '' = no project. */
export function TaskBoard({ boxes, mode, showDone, titles = true }: { boxes: string[]; mode: 'date' | 'custom'; showDone: boolean; titles?: boolean }) {
  const t = useT();
  const tasks = useCol('tasks');
  const projects = useCol('projects');
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const boxOf = (x: Doc) => x.projectId || '';
  const byBox = useMemo(() => {
    const m = new Map<string, Doc[]>(boxes.map((b) => [b, []]));
    for (const x of tasks) m.get(boxOf(x))?.push(x);
    return m;
  }, [tasks, boxes]);

  const onDragEnd = (e: DragEndEvent) => {
    const active = tasks.find((x) => x.id === e.active.id);
    const overId = e.over?.id as string | undefined;
    if (!active || !overId || overId === active.id) return;
    let target: string;
    let list: Doc[];
    let index: number;
    if (overId.startsWith('box:')) {
      target = overId.slice(4);
      list = sortTasks(byBox.get(target) || [], 'custom').open.filter((x) => x.id !== active.id);
      index = list.length;
    } else {
      const over = tasks.find((x) => x.id === overId);
      if (!over) return;
      target = boxOf(over);
      const full = sortTasks(byBox.get(target) || [], 'custom').open;
      const from = full.findIndex((x) => x.id === active.id);
      list = full.filter((x) => x.id !== active.id);
      index = list.findIndex((x) => x.id === over.id);
      if (from !== -1 && from <= index) index++; // moving down within the same box
    }
    const before = list[index - 1];
    const after = list[index];
    const order = before && after ? (orderOf(before) + orderOf(after)) / 2 : before ? orderOf(before) + 1000 : after ? orderOf(after) - 1000 : Date.now();
    db.put('tasks', { id: active.id, order, projectId: target || null });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      {boxes.map((b) => {
        const p = projects.find((x) => x.id === b);
        return (
          <TaskBox
            key={b}
            boxId={b}
            title={titles ? (b ? p?.name || '…' : t('noProject')) : undefined}
            image={p?.image}
            onTitleClick={b ? () => navigate('notes/p/' + b) : undefined}
            tasks={byBox.get(b) || []}
            mode={mode}
            showDone={showDone}
          />
        );
      })}
    </DndContext>
  );
}

export function SortToggle() {
  const t = useT();
  const { taskSort } = useSettings();
  return (
    <div className="seg">
      <button className={taskSort === 'date' ? 'on' : ''} onClick={() => saveSettings({ taskSort: 'date' })}>
        <Calendar /> {t('sortDate')}
      </button>
      <button className={taskSort === 'custom' ? 'on' : ''} onClick={() => saveSettings({ taskSort: 'custom' })}>
        <ArrowUpDown /> {t('sortCustom')}
      </button>
    </div>
  );
}

export function TasksPage() {
  const t = useT();
  const { taskSort } = useSettings();
  const projects = useCol('projects');
  const tasks = useCol('tasks');
  const [showDone, setShowDone] = useState(() => localPref('showDone', false));
  const [adding, setAdding] = useState(false);
  const boxes = useMemo(() => {
    const withTasks = new Set(tasks.filter((x) => !x.done).map((x) => x.projectId));
    const ps = [...projects].sort((a, b) => Number(withTasks.has(b.id)) - Number(withTasks.has(a.id)) || orderOf(a) - orderOf(b));
    return ['', ...ps.map((p) => p.id)];
  }, [projects, tasks]);

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('tasks')}</h1>
        <div className="spacer" />
        <SortToggle />
        <label className="toggle">
          <input
            type="checkbox"
            checked={showDone}
            onChange={(e) => {
              setShowDone(e.target.checked);
              setLocalPref('showDone', e.target.checked);
            }}
          />
          {t('showDone')}
        </label>
        <button className="btn primary new-task-btn" onClick={() => setAdding(true)} title={t('newTask')} aria-label={t('newTask')}>
          <Plus /> <span className="new-task-label">{t('newTask')}</span>
        </button>
      </header>
      <div className="task-boards">
        <TaskBoard boxes={boxes} mode={taskSort} showDone={showDone} />
      </div>
      {adding && <TaskDialog onClose={() => setAdding(false)} />}
    </div>
  );
}
