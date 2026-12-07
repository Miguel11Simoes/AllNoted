import { ReactNode, useEffect, useRef, useState } from 'react';
import { Folder, ImagePlus, Pencil, Plus, type LucideIcon } from 'lucide-react';
import { uploadFile } from '../lib/sync';
import { useT } from '../lib/i18n';

export function Modal({ title, onClose, children, wide }: { title?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog">
        {title && <h3 className="modal-title">{title}</h3>}
        {children}
      </div>
    </div>
  );
}

/** Dialog to create/edit something that has a name and an optional cover image. */
export function NameImageDialog({
  title,
  initialName = '',
  initialImage,
  onSave,
  onClose,
  onDelete,
}: {
  title: string;
  initialName?: string;
  initialImage?: string | null;
  onSave: (name: string, image: string | null) => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(initialName);
  const [image, setImage] = useState<string | null>(initialImage || null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      const up = await uploadFile(await downscaleImage(f, 1200), f.name.replace(/\.\w+$/, '.jpg'));
      setImage(up.url);
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(name.trim() || t('untitled'), image);
        }}
      >
        <label>
          <span>{t('name')}</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="image-pick" style={image ? { backgroundImage: `url(${image})` } : undefined} onClick={() => fileRef.current?.click()}>
          {!image && (
            <span>
              <ImagePlus /> {busy ? '…' : t('chooseImage')}
            </span>
          )}
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
        {image && (
          <button type="button" className="btn ghost small" onClick={() => setImage(null)}>
            {t('removeImage')}
          </button>
        )}
        <div className="row end gap">
          {onDelete && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: 'auto' }}
              onClick={() => confirm(t('confirmDelete')) && onDelete()}
            >
              {t('delete')}
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('cancel')}
          </button>
          <button className="btn primary" disabled={busy}>
            {t('save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Folder-like card with optional cover image. */
export function Tile({
  name,
  image,
  sub,
  onClick,
  onEdit,
  icon: Icon = Folder,
  sort,
}: {
  name: string;
  image?: string | null;
  sub?: ReactNode;
  icon?: LucideIcon;
  onClick: () => void;
  onEdit?: () => void;
  sort?: { 'data-sort-id': string; className?: string; onPointerDown: (e: React.PointerEvent) => void };
}) {
  return (
    <div {...sort} className={'tile' + (sort?.className ? ' ' + sort.className : '')} onClick={onClick} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <div className="tile-cover" style={image ? { backgroundImage: `url(${image})` } : undefined}>
        {!image && <Icon />}
      </div>
      <div className="tile-body">
        <div className="tile-name">{name}</div>
        {sub && <div className="tile-sub">{sub}</div>}
      </div>
      {onEdit && (
        <button
          className="tile-edit icon-btn tiny"
          title="Edit"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
        >
          <Pencil />
        </button>
      )}
    </div>
  );
}

export function AddTile({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="tile add-tile" onClick={onClick}>
      <Plus />
      <span>{label}</span>
    </button>
  );
}

export function Empty({ children, icon: Icon }: { children: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="empty">
      {Icon && <Icon />}
      {children}
    </div>
  );
}

/** Resize an image client-side so covers stay small and fast to sync. */
export async function downscaleImage(file: Blob, max: number): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', 0.85));
  } catch {
    return file;
  }
}

export function useIsMobile() {
  const q = '(max-width: 760px)';
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}

/**
 * Drag to reorder tiles in a grid. Mouse: press and move. Touch: hold ~0.35 s, then move.
 * Returns the live order and props to spread on each tile (data-sort-id + pointer handler).
 */
export function useSortable(ids: string[], onCommit: (ids: string[]) => void) {
  const [live, setLive] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const liveRef = useRef<string[] | null>(null);
  const order = live && live.length === ids.length && live.every((x) => ids.includes(x)) ? live : ids;

  const start = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button:not(.tile), a, input')) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const touch = e.pointerType !== 'mouse';
    let active = false;
    let timer = 0;
    const begin = () => {
      active = true;
      liveRef.current = [...order];
      setLive(liveRef.current);
      setDragId(id);
      navigator.vibrate?.(15);
    };
    const move = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) {
          if (touch) return end(); // finger moved before the hold: it's a scroll
          begin();
        } else return;
      }
      const el = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest('[data-sort-id]') as HTMLElement | null;
      const over = el?.dataset.sortId;
      const cur = liveRef.current!;
      if (!over || over === id) return;
      const next = cur.filter((x) => x !== id);
      const at = next.indexOf(over);
      const before = cur.indexOf(over) < cur.indexOf(id);
      next.splice(before ? at : at + 1, 0, id);
      liveRef.current = next;
      setLive(next);
    };
    const blockScroll = (ev: TouchEvent) => active && ev.preventDefault();
    const blockMenu = (ev: Event) => ev.preventDefault();
    const end = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('touchmove', blockScroll);
      window.removeEventListener('contextmenu', blockMenu);
      if (active) {
        // Swallow the click that follows the drop.
        const stop = (ev: Event) => (ev.stopPropagation(), ev.preventDefault());
        window.addEventListener('click', stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 50);
        const final = liveRef.current!;
        if (final.join() !== ids.join()) onCommit(final);
      }
      setDragId(null);
      setTimeout(() => setLive(null), 400); // keep the new order until the synced data catches up
    };
    const cancel = end; // a touch drag can end in pointercancel: treat it as a drop
    if (touch) timer = window.setTimeout(begin, 350);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('touchmove', blockScroll, { passive: false });
    window.addEventListener('contextmenu', blockMenu);
  };

  return {
    order,
    dragging: dragId != null,
    itemProps: (id: string) => ({
      'data-sort-id': id,
      className: dragId === id ? 'sorting' : undefined,
      onPointerDown: (e: React.PointerEvent) => start(e, id),
    }),
  };
}
