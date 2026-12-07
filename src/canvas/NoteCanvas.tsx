import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MousePointer2, PenLine, Highlighter, Eraser, Type, Paperclip, Undo2, Trash2, Minus, Plus, Maximize, Upload, LoaderCircle,
  FileText, LayoutGrid, PencilRuler, X, Search, ChevronUp, ChevronDown, Printer, Bold, Italic, Underline, Strikethrough, List, AArrowDown, AArrowUp,
} from 'lucide-react';
import { db, Doc, useCol, uid, localPref, setLocalPref } from '../lib/sync';
import { useT } from '../lib/i18n';
import { todayStr } from '../lib/dates';
import { Modal, useIsMobile } from '../components/ui';
import { ItemBox, View, HL_COLORS } from './items';
import { pathFromPoints, simplify, strokeHit, makeStroke } from './ink';
import { classify, importFile, ImportMode, NewItem, escapeHtml, fileIcon, youtubeId, videoItem } from './importers';

type Tool = 'select' | 'pen' | 'hl' | 'eraser' | 'text';
type Gesture =
  | { kind: 'none' }
  | { kind: 'wait' }
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'pinch'; d0: number; mx: number; my: number; v: { x: number; y: number; s: number } }
  | { kind: 'stroke'; pts: number[] }
  | { kind: 'erase' }
  | { kind: 'move'; id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean }
  | { kind: 'resize'; id: string; sx: number; ow: number; oh: number; os: number };

const PEN_COLORS = ['ink', '#e5484d', '#f59e0b', '#30a46c', '#3e63dd', '#8e4ec6', '#ffffff', '#111111'];
const PEN_SIZES = [1.5, 2.5, 4, 7];
const HL_PALETTE = ['#fde047', '#86efac', '#f9a8d4', '#93c5fd', '#fdba74'];
const HL_SIZES = [10, 18, 28];
const MIN_S = 0.01;
const MAX_S = 80;

type Patch = { col: 'items' | 'notes'; patch: Partial<Doc> & { id: string } };

export function NoteCanvas({ noteId }: { noteId: string }) {
  const t = useT();
  const allItems = useCol('items');
  const items = useMemo(() => allItems.filter((i) => i.noteId === noteId), [allItems, noteId]);
  const strokes = useMemo(() => items.filter((i) => i.type === 'stroke').sort((a, b) => (a.z || 0) - (b.z || 0)), [items]);
  const boxes = useMemo(() => items.filter((i) => i.type !== 'stroke').sort((a, b) => (a.z || 0) - (b.z || 0)), [items]);

  const vpRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const livePathRef = useRef<SVGPathElement>(null);
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const view = useRef(localPref(`view:${noteId}`, { x: 60, y: 60, s: 1 }));
  const [viewState, setViewState] = useState<View>({ ...view.current, vw: 1000, vh: 800 });
  const viewTimer = useRef<any>(null);

  const [tool, setToolState] = useState<Tool>(() => localPref('tool', 'select'));
  const [penColor, setPenColor] = useState(() => localPref('penColor', 'ink'));
  const [hlColor, setHlColor] = useState(() => localPref('hlColor', '#fde047'));
  const [penSize, setPenSize] = useState(() => localPref('penSize', 2.5));
  const [selected, setSelected] = useState<string | null>(null);
  const [find, setFind] = useState<{ q: string; i: number } | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [geo, setGeo] = useState<Record<string, Partial<Doc>>>({});
  const [pending, setPending] = useState<{ files: File[]; at: { x: number; y: number } | null } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const [hlSize, setHlSize] = useState(() => localPref('hlSize', 18));

  const measured = useRef(new Map<string, { w: number; h: number }>());
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const gesture = useRef<Gesture>({ kind: 'none' });
  const penSeen = useRef(false);
  const spaceHeld = useRef(false);
  const undoStack = useRef<Patch[][]>([]);
  const lastTouch = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  // Phone: tools hidden by default (view mode: scroll, zoom, double-tap = new text box).
  const mobile = useIsMobile();
  const [toolsOpen, setToolsOpen] = useState(false);
  const viewMode = mobile && !toolsOpen;
  const lastTap = useRef({ t: 0, x: 0, y: 0 });

  const setTool = (x: Tool) => {
    setToolState(x);
    setLocalPref('tool', x);
    if (x !== 'select' && x !== 'text') setSelected(null);
  };

  // ---------- view ----------
  const applyView = useCallback(() => {
    const { x, y, s } = view.current;
    const w = worldRef.current;
    const vp = vpRef.current;
    if (!w || !vp) return;
    w.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    w.style.setProperty('--inv', String(1 / s));
    let g = 32 * s;
    while (g < 16) g *= 4;
    while (g > 64) g /= 4;
    vp.style.backgroundSize = `${g}px ${g}px`;
    vp.style.backgroundPosition = `${x}px ${y}px`;
    if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${s >= 1 ? Math.round(s * 100) : +(s * 100).toFixed(s < 0.1 ? 1 : 0)}%`;
    clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => {
      setViewState({ ...view.current, vw: vp.clientWidth, vh: vp.clientHeight });
      setLocalPref(`view:${noteId}`, view.current);
    }, 180);
  }, [noteId]);

  useEffect(() => {
    applyView();
    const vp = vpRef.current!;
    const ro = new ResizeObserver(() => applyView());
    ro.observe(vp);
    return () => ro.disconnect();
  }, [applyView]);

  const toWorld = (cx: number, cy: number) => {
    const r = vpRef.current!.getBoundingClientRect();
    const { x, y, s } = view.current;
    return { x: (cx - r.left - x) / s, y: (cy - r.top - y) / s };
  };

  const zoomAt = (cx: number, cy: number, factor: number) => {
    const r = vpRef.current!.getBoundingClientRect();
    const v = view.current;
    const s2 = Math.min(MAX_S, Math.max(MIN_S, v.s * factor));
    const px = cx - r.left;
    const py = cy - r.top;
    view.current = { s: s2, x: px - ((px - v.x) * s2) / v.s, y: py - ((py - v.y) * s2) / v.s };
    applyView();
  };

  const zoomCenter = (factor: number) => {
    const r = vpRef.current!.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  };

  const sizeOf = (i: Doc) => {
    const m = measured.current.get(i.id);
    return { w: m?.w ?? i.w ?? 300, h: m?.h ?? i.h ?? 200 };
  };

  const fit = () => {
    if (!items.length) {
      view.current = { x: 60, y: 60, s: 1 };
      return applyView();
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of items) {
      const { w, h } = sizeOf(i);
      x0 = Math.min(x0, i.x); y0 = Math.min(y0, i.y);
      x1 = Math.max(x1, i.x + w); y1 = Math.max(y1, i.y + h);
    }
    const vp = vpRef.current!;
    const s = Math.min(MAX_S, Math.max(MIN_S, Math.min((vp.clientWidth - 80) / (x1 - x0 || 1), (vp.clientHeight - 80) / (y1 - y0 || 1))));
    view.current = { s, x: (vp.clientWidth - (x1 - x0) * s) / 2 - x0 * s, y: (vp.clientHeight - (y1 - y0) * s) / 2 - y0 * s };
    applyView();
  };

  /** A free spot to the right of all existing content, aligned with the top of the view. */
  /** Where pasted/inserted content goes: in the area you are looking at, below what is already there
   *  (so pasting several images stacks them one under the other instead of sending each far to the right). */
  const freeSpot = () => {
    const { x, y, s } = view.current;
    const r = vpRef.current?.getBoundingClientRect();
    const vw = (r?.width || 1000) / s;
    const vh = (r?.height || 800) / s;
    const vx0 = -x / s;
    const vy0 = -y / s;
    let bottom = -Infinity;
    for (const i of items) {
      const { w, h } = sizeOf(i);
      if (i.x < vx0 + vw && i.x + w > vx0 && i.y < vy0 + vh && i.y + h > vy0) bottom = Math.max(bottom, i.y + h);
    }
    return { x: vx0 + 40 / s, y: bottom === -Infinity ? vy0 + 70 / s : bottom + 40 / s };
  };

  /** Scroll just enough to show the top of newly added content (keeps what is above it in view). */
  const showSpot = (p: { x: number; y: number }) => {
    const { s } = view.current;
    const r = vpRef.current?.getBoundingClientRect();
    const vh = (r?.height || 800) / s;
    const vy0 = -view.current.y / s;
    if (p.y > vy0 + vh * 0.6) {
      view.current = { ...view.current, y: -(p.y - vh * 0.35) * s };
      applyView();
    }
  };

/** Select every character of a text box (Ctrl+A). */
  const selectAllText = (id: string) => {
    const go = () => {
      const el = vpRef.current?.querySelector(`[data-item="${id}"] .text-content`) as HTMLElement | null;
      if (!el || !el.isContentEditable) return false;
      el.focus();
      const r = document.createRange();
      r.selectNodeContents(el);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
      return true;
    };
    if (!go()) setTimeout(() => requestAnimationFrame(() => go()), 30);
  };

  // Wheel: zoom (default) or scroll; pinch on trackpads arrives as ctrl+wheel.
  useEffect(() => {
    const vp = vpRef.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.toolbar, .modal')) return;
      e.preventDefault();
      const mult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * mult;
      const dy = e.deltaY * mult;
      const wheelZoom = localPref('wheel', 'zoom') === 'zoom';
      if (e.ctrlKey || (wheelZoom && !e.shiftKey)) {
        const d = Math.max(-120, Math.min(120, dy));
        zoomAt(e.clientX, e.clientY, Math.exp(-d * (e.ctrlKey ? 0.012 : 0.0018)));
      } else {
        view.current = { ...view.current, x: view.current.x - (e.shiftKey ? dy : dx), y: view.current.y - (e.shiftKey ? dx : dy) };
        applyView();
      }
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [applyView]);

  // ---------- data helpers ----------
  const touchNote = useRef(0);
  const markActivity = () => {
    if (Date.now() - touchNote.current < 60_000) return;
    touchNote.current = Date.now();
    const note = db.get('notes', noteId);
    if (!note) return;
    const today = todayStr();
    const days: string[] = note.days || [];
    db.put('notes', { id: noteId, editedAt: Date.now(), ...(days.includes(today) ? {} : { days: [...days, today].slice(-400) }) });
  };

  const commit = (patches: Patch[], revert: Patch[]) => {
    db.putMany(patches);
    undoStack.current.push(revert);
    if (undoStack.current.length > 200) undoStack.current.shift();
    markActivity();
  };

  const maxZ = () => items.reduce((m, i) => Math.max(m, i.z || 0), 0);

  const addItems = (list: NewItem[]) => {
    let z = maxZ();
    const created = list.map((it) => ({ ...it, id: uid(), noteId, z: ++z, createdAt: Date.now() }));
    commit(
      created.map((patch) => ({ col: 'items', patch })),
      created.map((c) => ({ col: 'items', patch: { id: c.id, deleted: true } })),
    );
    return created;
  };

  const deleteItem = (id: string) => {
    commit([{ col: 'items', patch: { id, deleted: true } }], [{ col: 'items', patch: { id, deleted: false } }]);
    if (selected === id) setSelected(null);
    if (editing === id) setEditing(null);
  };

  const undo = () => {
    const rev = undoStack.current.pop();
    if (rev) db.putMany(rev);
    setSelected(null);
  };

  const onMeasure = useCallback((id: string, w: number, h: number) => {
    measured.current.set(id, { w, h });
  }, []);

  const onCommitText = useCallback(
    (id: string, html: string) => {
      const item = db.get('items', id);
      setEditing((cur) => (cur === id ? null : cur));
      if (!item) return;
      const clean = html.replace(/<br\s*\/?>$/i, '');
      const empty = !clean.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').trim();
      if (empty) {
        db.put('items', { id, deleted: true });
        return;
      }
      if (clean !== item.html) commit([{ col: 'items', patch: { id, html: clean } }], [{ col: 'items', patch: { id, html: item.html || '' } }]);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [noteId],
  );

  const onToggleLine = useCallback((id: string, line: number) => {
    const item = db.get('items', id);
    if (!item) return;
    const hl = { ...(item.hl || {}) };
    const cur = hl[line];
    if (cur === undefined) hl[line] = 0;
    else if (cur >= HL_COLORS.length - 1) delete hl[line];
    else hl[line] = cur + 1;
    db.put('items', { id, hl });
  }, []);

  // ---------- pointer handling ----------
  const hitStroke = (wx: number, wy: number) => {
    const r = 7 / view.current.s;
    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = { ...strokes[i], ...(geo[strokes[i].id] || {}) };
      if (strokeHit(s as any, wx, wy, r)) return strokes[i];
    }
    return null;
  };

  const eraseAt = (wx: number, wy: number) => {
    const s = hitStroke(wx, wy);
    if (s) deleteItem(s.id);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.toolbar, .modal, .src-badge, .ln, a, [contenteditable="true"]')) return;
    if (e.pointerType === 'pen') penSeen.current = true;
    if (e.pointerType === 'touch') lastTouch.current = Date.now();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    vpRef.current!.setPointerCapture(e.pointerId);
    (document.activeElement as HTMLElement)?.blur?.();

    // Second finger: switch to pinch-zoom, discarding whatever the first finger started.
    if (pointers.current.size === 2) {
      const g = gesture.current;
      if (g.kind === 'stroke' && livePathRef.current) livePathRef.current.setAttribute('d', '');
      if (g.kind === 'move' || g.kind === 'resize') setGeo({});
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, v: { ...view.current } };
      return;
    }
    if (pointers.current.size > 2) return;

    const w = toWorld(e.clientX, e.clientY);
    const panGesture = () => (gesture.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.current.x, vy: view.current.y });
    const fingerWithPen = e.pointerType === 'touch' && penSeen.current;

    if (e.button === 1 || e.button === 2 || spaceHeld.current) return void panGesture();

    if (viewMode) {
      const now = Date.now();
      const lt = lastTap.current;
      const dbl = now - lt.t < 320 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30;
      lastTap.current = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY };
      if (dbl) {
        e.preventDefault();
        const hit = (target.closest('[data-item]') as HTMLElement | null)?.dataset.item;
        const it = hit ? db.get('items', hit) : null;
        if (it?.type === 'text') {
          setSelected(it.id);
          setEditing(it.id);
        } else {
          const s = view.current.s;
          const [created] = addItems([{ type: 'text', html: '', x: w.x, y: w.y - 12 / s, w: Math.min(360, (vpRef.current?.clientWidth || 400) - 40) / s, fontSize: 20 / s, color: null }]);
          setSelected(created.id);
          setEditing(created.id);
        }
        gesture.current = { kind: 'none' };
        return;
      }
      setSelected(null);
      setEditing(null);
      return void panGesture();
    }


    if (tool === 'pen' || tool === 'hl') {
      if (fingerWithPen) return void panGesture();
      gesture.current = { kind: 'stroke', pts: [w.x, w.y] };
      updateLive([w.x, w.y]);
      return;
    }
    if (tool === 'eraser') {
      if (fingerWithPen) return void panGesture();
      gesture.current = { kind: 'erase' };
      eraseAt(w.x, w.y);
      return;
    }

    const itemEl = target.closest('[data-item]') as HTMLElement | null;
    const itemId = itemEl?.dataset.item;

    if (target.classList.contains('resize-handle') && itemId) {
      const it = db.get('items', itemId)!;
      const sz = sizeOf(it);
      gesture.current = { kind: 'resize', id: itemId, sx: e.clientX, ow: sz.w, oh: sz.h, os: it.scale || 1 };
      return;
    }

    if (tool === 'text') {
      e.preventDefault(); // keep focus in the text box we are about to create
      const it = itemId ? db.get('items', itemId) : null;
      if (it?.type === 'text') {
        setSelected(it.id);
        setEditing(it.id);
      } else {
        const s = view.current.s;
        const [created] = addItems([{ type: 'text', html: '', x: w.x, y: w.y - 12 / s, w: 360 / s, fontSize: 20 / s, color: null }]);
        setSelected(created.id);
        setEditing(created.id);
      }
      gesture.current = { kind: 'none' };
      return;
    }

    // Select tool: strokes are drawn on top, so they win the hit test.
    const stroke = hitStroke(w.x, w.y);
    const hitId = stroke?.id || itemId;
    if (hitId) {
      const it = db.get('items', hitId)!;
      setSelected(hitId);
      if (editing && editing !== hitId) setEditing(null);
      gesture.current = { kind: 'move', id: hitId, sx: e.clientX, sy: e.clientY, ox: it.x, oy: it.y, moved: false };
      return;
    }
    setSelected(null);
    setEditing(null);
    panGesture();
  };

  const updateLive = (pts: number[]) => {
    const p = livePathRef.current;
    if (!p) return;
    const s = view.current.s;
    p.setAttribute('d', pathFromPoints(pts));
    p.setAttribute('stroke', tool === 'hl' ? hlColor : penColor === 'ink' ? 'currentColor' : penColor);
    p.setAttribute('stroke-width', String((tool === 'hl' ? hlSize : penSize) / s));
    p.setAttribute('opacity', tool === 'hl' ? '0.4' : '1');
    p.setAttribute('stroke-linecap', tool === 'hl' ? 'butt' : 'round');
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const ptr = pointers.current.get(e.pointerId);
    if (!ptr) return;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    const g = gesture.current;
    switch (g.kind) {
      case 'pinch': {
        const [a, b] = [...pointers.current.values()];
        if (!a || !b) return;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const r = vpRef.current!.getBoundingClientRect();
        const s2 = Math.min(MAX_S, Math.max(MIN_S, (g.v.s * d) / (g.d0 || 1)));
        const wx = (g.mx - r.left - g.v.x) / g.v.s;
        const wy = (g.my - r.top - g.v.y) / g.v.s;
        view.current = { s: s2, x: mx - r.left - wx * s2, y: my - r.top - wy * s2 };
        applyView();
        return;
      }
      case 'pan':
        view.current = { ...view.current, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy };
        applyView();
        return;
      case 'stroke': {
        if (tool === 'hl') {
          const w = toWorld(e.clientX, e.clientY);
          const [x0, y0] = g.pts;
          let x = w.x;
          let y = w.y;
          const ang = Math.abs((Math.atan2(y - y0, x - x0) * 180) / Math.PI);
          if (ang < 6 || ang > 174) y = y0;
          else if (Math.abs(ang - 90) < 6) x = x0;
          g.pts = [x0, y0, x, y];
          updateLive(g.pts);
          return;
        }
        const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() || [e.nativeEvent];
        for (const ev of evs) {
          const w = toWorld(ev.clientX, ev.clientY);
          g.pts.push(w.x, w.y);
        }
        updateLive(g.pts);
        return;
      }
      case 'erase': {
        const w = toWorld(e.clientX, e.clientY);
        eraseAt(w.x, w.y);
        return;
      }
      case 'move': {
        const s = view.current.s;
        const dx = (e.clientX - g.sx) / s;
        const dy = (e.clientY - g.sy) / s;
        if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
        g.moved = true;
        setGeo({ [g.id]: { x: g.ox + dx, y: g.oy + dy } });
        return;
      }
      case 'resize': {
        const it = db.get('items', g.id);
        if (!it) return;
        const nw = Math.max(40 / view.current.s, g.ow + (e.clientX - g.sx) / view.current.s);
        const f = nw / g.ow;
        if (it.type === 'image' || it.type === 'page' || it.type === 'video') setGeo({ [g.id]: { w: nw, h: g.oh * f } });
        else if (it.type === 'code' || it.type === 'file') setGeo({ [g.id]: { scale: g.os * f } });
        else setGeo({ [g.id]: { w: nw } });
        return;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g.kind === 'pinch') {
      // Wait until all fingers are lifted before starting anything new.
      gesture.current = pointers.current.size ? { kind: 'wait' } : { kind: 'none' };
      return;
    }
    if (pointers.current.size) return;
    gesture.current = { kind: 'none' };
    switch (g.kind) {
      case 'stroke': {
        livePathRef.current?.setAttribute('d', '');
        const s = view.current.s;
        const pts = tool === 'hl' ? g.pts : simplify(g.pts, 0.8 / s);
        if (tool === 'hl' && Math.hypot(pts[2] - pts[0], pts[3] - pts[1]) * s < 4) return;
        const width = (tool === 'hl' ? hlSize : penSize) / s;
        addItems([{ type: 'stroke', tool: tool === 'hl' ? 'hl' : 'pen', color: tool === 'hl' ? hlColor : penColor, width, ...makeStroke(pts) }]);
        return;
      }
      case 'move': {
        const it = db.get('items', g.id);
        const ov = geo[g.id];
        setGeo({});
        if (g.moved && it && ov) commit([{ col: 'items', patch: { id: g.id, x: ov.x, y: ov.y } }], [{ col: 'items', patch: { id: g.id, x: it.x, y: it.y } }]);
        else if (!g.moved && it?.type === 'text' && e.detail >= 2) setEditing(g.id);
        return;
      }
      case 'resize': {
        const it = db.get('items', g.id);
        const ov = geo[g.id];
        setGeo({});
        if (it && ov) {
          const prev: Record<string, any> = {};
          for (const k of Object.keys(ov)) prev[k] = it[k] ?? null;
          commit([{ col: 'items', patch: { id: g.id, ...ov } }], [{ col: 'items', patch: { id: g.id, ...prev } }]);
        }
        return;
      }
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (viewMode) return; // handled as a double-tap in onPointerDown
    const itemId = (e.target as HTMLElement).closest('[data-item]')?.getAttribute('data-item');
    const it = itemId && db.get('items', itemId);
    if (it && it.type === 'text') {
      setSelected(it.id);
      setEditing(it.id);
    } else if (!it && tool === 'select') {
      const w = toWorld(e.clientX, e.clientY);
      const s = view.current.s;
      const [created] = addItems([{ type: 'text', html: '', x: w.x, y: w.y - 12 / s, w: 360 / s, fontSize: 20 / s, color: null }]);
      setSelected(created.id);
      setEditing(created.id);
    }
  };

  // ---------- keyboard & clipboard ----------
  useEffect(() => {
    const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(el.tagName));
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditing(null);
        setSelected(null);
        (document.activeElement as HTMLElement)?.blur?.();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'f' && !document.querySelector('.modal')) {
        e.preventDefault();
        setFind((f) => f || { q: '', i: 0 });
        setTimeout(() => findInput.current?.select(), 0);
        return;
      }
      if (mod && e.key.toLowerCase() === 'a' && !document.querySelector('.modal')) {
        const tgt = e.target as HTMLElement;
        if (tgt instanceof HTMLInputElement || tgt instanceof HTMLTextAreaElement) return; // normal select-all in fields
        e.preventDefault(); // never select the whole page
        const id = editing || (selected && db.get('items', selected)?.type === 'text' ? selected : null);
        if (id) {
          if (editing !== id) setEditing(id);
          selectAllText(id);
        }
        return;
      }
      if (isTyping(e.target) || document.querySelector('.modal')) return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        deleteItem(selected);
      } else if (e.key === ' ') {
        spaceHeld.current = true;
        vpRef.current?.classList.add('grab');
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const map: Record<string, Tool> = { v: 'select', p: 'pen', h: 'hl', e: 'eraser', t: 'text' };
        const k = e.key.toLowerCase();
        if (map[k]) setTool(map[k]);
        else if (k === '+' || k === '=') zoomCenter(1.25);
        else if (k === '-') zoomCenter(0.8);
        else if (k === '0') fit();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        spaceHeld.current = false;
        vpRef.current?.classList.remove('grab');
      }
    };
    const paste = (e: ClipboardEvent) => {
      if (!e.clipboardData) return;
      // Images/files are always added to the canvas, even while a text box has the cursor (a text box only takes text).
      const hasFiles = e.clipboardData.files.length > 0;
      if (isTyping(e.target) && !(hasFiles && (e.target as HTMLElement).closest?.('.item'))) return;
      if (hasFiles) {
        setEditing(null);
        (document.activeElement as HTMLElement)?.blur?.();
      }
      const files = [...e.clipboardData.files];
      const r = vpRef.current!.getBoundingClientRect();
      const at = toWorld(r.left + r.width / 3, r.top + r.height / 3);
      if (files.length) {
        e.preventDefault();
        runImport(files, 'print', null);
        return;
      }
      const text = e.clipboardData.getData('text/plain');
      const yt = youtubeId(text);
      // On the phone video links stay plain text (no player there).
      if (yt && !matchMedia('(max-width: 760px)').matches) {
        e.preventDefault();
        addItems([videoItem({ yt, name: 'YouTube' }, { at, k: 1 / view.current.s })]);
        return;
      }
      if (text) {
        e.preventDefault();
        const s = view.current.s;
        addItems([{ type: 'text', html: escapeHtml(text).replace(/\n/g, '<br>'), x: at.x, y: at.y, w: 480 / s, fontSize: 18 / s, color: null }]);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('paste', paste);
    };
  });

  // ---------- importing files ----------
  const runImport = async (files: File[], mode: ImportMode, dropAt: { x: number; y: number } | null) => {
    setPending(null);
    const at = dropAt || freeSpot();
    if (!dropAt) showSpot(at);
    const k = 1 / view.current.s;
    let x = at.x;
    let officeWarned = false;
    try {
      for (const f of files) {
        const fileMode = mode === 'overview' && classify(f.name, f.type).kind !== 'markdown' ? 'print' : mode;
        const created = await importFile(f, fileMode, {
          at: { x, y: at.y },
          k,
          onProgress: (m) => setProgress(m),
          officeMissing: () => {
            if (!officeWarned) alert(t('officeNeedsLibre'));
            officeWarned = true;
          },
        });
        addItems(created);
        const right = Math.max(...created.map((c) => c.x + (c.w || 300 * k)));
        x = right + 40 * k;
      }
    } catch (err: any) {
      alert(err.message || String(err));
    } finally {
      setProgress(null);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    const at = toWorld(e.clientX, e.clientY);
    const kindsOf = files.map((f) => classify(f.name, f.type).kind);
    if (kindsOf.every((k) => k === 'video' || k === 'image')) runImport(files, 'print', at);
    else if (kindsOf.every((k) => k === 'other' || k === 'video')) runImport(files, 'attach', at);
    else setPending({ files, at });
  };

  // ---------- find (Ctrl+F) ----------
  const itemText = (i: Doc) => {
    if (i.type === 'text') return String(i.html || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (i.type === 'md') return String(i.md || '');
    return [i.name, i.src?.name].filter(Boolean).join(' ');
  };
  const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); // ignore accents
  const matches = useMemo(() => {
    const q = find ? norm(find.q.trim()) : '';
    if (!q) return [] as Doc[];
    return items
      .filter((i) => i.type !== 'stroke' && norm(itemText(i)).includes(q))
      .sort((a, b) => a.y - b.y || a.x - b.x);
  }, [find?.q, items]);
  const goToMatch = (k: number) => {
    if (!matches.length) return;
    const i = ((k % matches.length) + matches.length) % matches.length;
    setFind((f) => (f ? { ...f, i } : f));
    const it = matches[i];
    const { w, h } = sizeOf(it);
    const r = vpRef.current!.getBoundingClientRect();
    const s0 = view.current.s;
    const s = Math.min(Math.max(s0, 0.35), 2.5);
    view.current = { s, x: r.width / 2 - (it.x + w / 2) * s, y: r.height / 2 - (it.y + Math.min(h, r.height / s) / 2) * s };
    applyView();
    setSelected(it.id);
  };
  useEffect(() => {
    if (find?.q && matches.length) goToMatch(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [find?.q]);

  // ---------- render ----------
  const vs = viewState;
  const visible = (i: Doc) => {
    if (i.id === selected || i.id === editing) return true;
    const { w, h } = sizeOf(i);
    const vx0 = -vs.x / vs.s;
    const vy0 = -vs.y / vs.s;
    const vw = vs.vw / vs.s;
    const vh = vs.vh / vs.s;
    return i.x + w > vx0 - vw && i.x < vx0 + 2 * vw && i.y + h > vy0 - vh && i.y < vy0 + 2 * vh;
  };

  const selItem = selected ? items.find((i) => i.id === selected) : undefined;
  const selStroke = selItem?.type === 'stroke' ? { ...selItem, ...(geo[selItem.id] || {}) } : null;
  const kinds = pending ? new Set(pending.files.map((f) => classify(f.name, f.type).kind)) : null;

  return (
    <div
      className={`canvas-vp tool-${tool}` + (dropping ? ' dropping' : '')}
      ref={vpRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={onDrop}
    >
      <div className="canvas-world" ref={worldRef}>
        {boxes.filter(visible).map((i) => (
          <ItemBox
            key={i.id}
            item={i}
            geo={geo[i.id]}
            selected={selected === i.id}
            editing={editing === i.id}
            view={i.type === 'page' ? vs : undefined}
            onMeasure={onMeasure}
            onCommitText={onCommitText}
            onToggleLine={onToggleLine}
          />
        ))}
        <svg className="ink" width="1" height="1">
          {strokes.filter(visible).map((s) => {
            const g = geo[s.id];
            return (
              <path
                key={s.id}
                d={pathFromPoints(s.points)}
                transform={`translate(${g?.x ?? s.x} ${g?.y ?? s.y})`}
                stroke={s.color === 'ink' ? 'currentColor' : s.color}
                strokeWidth={s.width}
                opacity={s.tool === 'hl' ? 0.4 : 1}
                strokeLinecap={s.tool === 'hl' ? 'butt' : 'round'}
                strokeLinejoin="round"
                fill="none"
              />
            );
          })}
          <path ref={livePathRef} fill="none" strokeLinejoin="round" />
          {selStroke && (
            <rect
              className="stroke-sel"
              x={selStroke.x - 6 / vs.s}
              y={selStroke.y - 6 / vs.s}
              width={selStroke.w + 12 / vs.s}
              height={selStroke.h + 12 / vs.s}
            />
          )}
        </svg>
      </div>

      {dropping && (
        <div className="drop-overlay">
          <div>
            <Upload />
            {t('dropHere')}
          </div>
        </div>
      )}
      {progress && (
        <div className="progress-toast">
          <LoaderCircle className="spin" size={16} /> {t('printing')} {progress}
        </div>
      )}

      {mobile && (
        <button className={'tools-toggle icon-btn' + (toolsOpen ? ' on' : '')} onPointerDown={(e) => e.stopPropagation()} onClick={() => setToolsOpen(!toolsOpen)} title={t('tools')}>
          {toolsOpen ? <X /> : <PencilRuler />}
        </button>
      )}
      {!viewMode && <>
      <div className="toolbar" onPointerDown={(e) => e.stopPropagation()}>
        <ToolBtn on={tool === 'select'} onClick={() => setTool('select')} title={t('select') + ' (V)'}>
          <MousePointer2 />
        </ToolBtn>
        <ToolBtn on={tool === 'pen'} onClick={() => setTool('pen')} title={t('pen') + ' (P)'}>
          <PenLine />
          <i className={'swatch' + (penColor === 'ink' ? ' ink-dot' : '')} style={{ background: penColor === 'ink' ? 'var(--ink)' : penColor }} />
        </ToolBtn>
        <ToolBtn on={tool === 'hl'} onClick={() => setTool('hl')} title={t('highlighter') + ' (H)'}>
          <Highlighter />
          <i className="swatch" style={{ background: hlColor }} />
        </ToolBtn>
        <ToolBtn on={tool === 'eraser'} onClick={() => setTool('eraser')} title={t('eraser') + ' (E)'}>
          <Eraser />
        </ToolBtn>
        <ToolBtn on={tool === 'text'} onClick={() => setTool('text')} title={t('text') + ' (T)'}>
          <Type />
        </ToolBtn>
        <span className="tb-sep" />
        <ToolBtn onClick={() => fileInput.current?.click()} title={t('insertFile')}>
          <Paperclip />
        </ToolBtn>
        <ToolBtn onClick={undo} title={t('undo') + ' (Ctrl+Z)'}>
          <Undo2 />
        </ToolBtn>
        {selected && (
          <ToolBtn onClick={() => deleteItem(selected)} title={t('delete') + ' (Del)'}>
            <Trash2 />
          </ToolBtn>
        )}
        <span className="tb-sep" />
        <ToolBtn onClick={() => zoomCenter(0.8)} title={t('zoomOut')}>
          <Minus />
        </ToolBtn>
        <span className="zoom-label" ref={zoomLabelRef} onClick={fit} title={t('fit')}>
          100%
        </span>
        <ToolBtn onClick={() => zoomCenter(1.25)} title={t('zoomIn')}>
          <Plus />
        </ToolBtn>
        <ToolBtn onClick={fit} title={t('fit') + ' (0)'}>
          <Maximize />
        </ToolBtn>
      </div>

      {tool === 'pen' && !editing && (
        <div className="toolbar subbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="tb-label">{t('color')}</span>
          {PEN_COLORS.map((c) => (
            <button
              key={c}
              title={c === 'ink' ? t('inkDefault') : c}
              className={'swatch-btn' + (c === 'ink' ? ' ink-sw' : '') + (penColor === c ? ' on' : '')}
              style={c === 'ink' ? undefined : { background: c }}
              onClick={() => {
                setPenColor(c);
                setLocalPref('penColor', c);
              }}
            />
          ))}
          <span className="tb-sep" />
          <span className="tb-label">{t('size')}</span>
          {PEN_SIZES.map((sz) => (
            <button
              key={sz}
              className={'size-btn' + (penSize === sz ? ' on' : '')}
              onClick={() => {
                setPenSize(sz);
                setLocalPref('penSize', sz);
              }}
            >
              <i style={{ width: sz * 1.6 + 2, height: sz * 1.6 + 2 }} />
            </button>
          ))}
        </div>
      )}

      {tool === 'hl' && !editing && (
        <div className="toolbar subbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="tb-label">{t('color')}</span>
          {HL_PALETTE.map((c) => (
            <button
              key={c}
              className={'swatch-btn' + (hlColor === c ? ' on' : '')}
              style={{ background: c }}
              onClick={() => {
                setHlColor(c);
                setLocalPref('hlColor', c);
              }}
            />
          ))}
          <span className="tb-sep" />
          <span className="tb-label">{t('size')}</span>
          {HL_SIZES.map((sz) => (
            <button
              key={sz}
              className={'size-btn line-btn' + (hlSize === sz ? ' on' : '')}
              onClick={() => {
                setHlSize(sz);
                setLocalPref('hlSize', sz);
              }}
            >
              <i style={{ height: sz / 3 }} />
            </button>
          ))}
          <span className="tb-sep" />
          <span className="tb-label" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>
            {t('straightHint')}
          </span>
        </div>
      )}
      </>}

      {find && (
        <div className="find-bar" onPointerDown={(e) => e.stopPropagation()}>
          <Search size={15} />
          <input
            ref={findInput}
            autoFocus
            value={find.q}
            placeholder={t('searchNote')}
            onChange={(e) => setFind({ q: e.target.value, i: 0 })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goToMatch(find.i + (e.shiftKey ? -1 : 1));
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setFind(null);
              }
            }}
          />
          <span className="find-count">{find.q.trim() ? (matches.length ? `${find.i + 1}/${matches.length}` : '0/0') : ''}</span>
          <button className="icon-btn tiny" disabled={!matches.length} onClick={() => goToMatch(find.i - 1)} title="Shift+Enter">
            <ChevronUp />
          </button>
          <button className="icon-btn tiny" disabled={!matches.length} onClick={() => goToMatch(find.i + 1)} title="Enter">
            <ChevronDown />
          </button>
          <button className="icon-btn tiny" onClick={() => setFind(null)} title="Esc">
            <X />
          </button>
        </div>
      )}

      {editing && <TextFormatBar itemId={editing} />}

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files || [])];
          e.target.value = '';
          if (!files.length) return;
          setPending({ files, at: null });
        }}
      />

      {pending && kinds && (
        <Modal title={t('printOrAttach')} onClose={() => setPending(null)}>
          <ul className="file-list">
            {pending.files.map((f) => {
              const Icon = fileIcon(f.name);
              return (
                <li key={f.name}>
                  <Icon size={15} /> {f.name}
                </li>
              );
            })}
          </ul>
          <div className="choice-list">
            {kinds.has('markdown') ? (
              <>
                <button className="choice" onClick={() => runImport(pending.files, 'print', pending.at)}>
                  <FileText />
                  <div>
                    <b>{t('printDocument')}</b>
                  </div>
                </button>
                <button className="choice" onClick={() => runImport(pending.files, 'overview', pending.at)}>
                  <LayoutGrid />
                  <div>
                    <b>{t('printOverview')}</b>
                  </div>
                </button>
              </>
            ) : (
              !(kinds.size === 1 && kinds.has('other')) && (
                <button className="choice" onClick={() => runImport(pending.files, 'print', pending.at)}>
                  <Printer />
                  <div>
                    <b>{t('printToNote')}</b>
                  </div>
                </button>
              )
            )}
            <button className="choice" onClick={() => runImport(pending.files, 'attach', pending.at)}>
              <Paperclip />
              <div>
                <b>{t('attachOnly')}</b>
              </div>
            </button>
          </div>
          <div className="row end" style={{ marginTop: 14 }}>
            <button className="btn ghost" onClick={() => setPending(null)}>
              {t('cancel')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ToolBtn({ on, onClick, title, children }: { on?: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button className={'tb-btn' + (on ? ' on' : '')} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

const TEXT_COLORS = ['ink', '#e5484d', '#f59e0b', '#30a46c', '#3e63dd', '#8e4ec6'];

function TextFormatBar({ itemId }: { itemId: string }) {
  const keep = (e: React.PointerEvent | React.MouseEvent) => e.preventDefault();
  const exec = (cmd: string, val?: string) => document.execCommand(cmd, false, val);
  const resize = (f: number) => {
    const it = db.get('items', itemId);
    if (it) db.put('items', { id: itemId, fontSize: (it.fontSize || 20) * f });
  };
  const inkColor = () => getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#888';
  return (
    <div className="toolbar subbar" onPointerDown={(e) => (keep(e), e.stopPropagation())} onMouseDown={keep}>
      <button className="tb-btn" onClick={() => exec('bold')} title="Bold">
        <Bold />
      </button>
      <button className="tb-btn" onClick={() => exec('italic')} title="Italic">
        <Italic />
      </button>
      <button className="tb-btn" onClick={() => exec('underline')} title="Underline">
        <Underline />
      </button>
      <button className="tb-btn" onClick={() => exec('strikeThrough')} title="Strikethrough">
        <Strikethrough />
      </button>
      <button className="tb-btn" onClick={() => exec('insertUnorderedList')} title="List">
        <List />
      </button>
      <button className="tb-btn" onClick={() => exec('hiliteColor', 'rgba(250,204,21,.35)')} title="Highlight">
        <Highlighter />
      </button>
      <span className="tb-sep" />
      {TEXT_COLORS.map((c) => (
        <button
          key={c}
          className={'swatch-btn small' + (c === 'ink' ? ' ink-sw' : '')}
          style={c === 'ink' ? undefined : { background: c }}
          onClick={() => exec('foreColor', c === 'ink' ? inkColor() : c)}
        />
      ))}
      <span className="tb-sep" />
      <button className="tb-btn" onClick={() => resize(1 / 1.2)} title="Smaller">
        <AArrowDown />
      </button>
      <button className="tb-btn" onClick={() => resize(1.2)} title="Larger">
        <AArrowUp />
      </button>
    </div>
  );
}
