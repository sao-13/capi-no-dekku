import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { ImagePlus, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { imageDraftFrom, type CardDraft } from '../lib/draft';
import { useImageUrl } from '../lib/images';
import { uid } from '../lib/store';
import type { Mask, MaskColor } from '../lib/types';
import { MASK_COLORS, maskStyle } from './OcclusionView';
import './Occlusion.css';

interface Props {
  draft: CardDraft;
  onChange: (draft: CardDraft) => void;
  idPrefix: string;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));
/** Smallest box side, as a fraction of the image. */
const MIN_SIDE = 0.02;
type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Move the whole box, or the sides a handle grabs, by (dx, dy), keeping it inside the image and not too small. */
function dragged(m: Mask, mode: 'move' | Handle, dx: number, dy: number): Mask {
  if (mode === 'move') return { ...m, x: clamp(Math.min(1 - m.w, m.x + dx)), y: clamp(Math.min(1 - m.h, m.y + dy)) };
  let { x, y, w, h } = m;
  if (mode.includes('e')) w = Math.max(MIN_SIDE, Math.min(1 - m.x, m.w + dx));
  if (mode.includes('s')) h = Math.max(MIN_SIDE, Math.min(1 - m.y, m.h + dy));
  if (mode.includes('w')) {
    x = Math.max(0, Math.min(m.x + m.w - MIN_SIDE, m.x + dx));
    w = m.x + m.w - x;
  }
  if (mode.includes('n')) {
    y = Math.max(0, Math.min(m.y + m.h - MIN_SIDE, m.y + dy));
    h = m.y + m.h - y;
  }
  return { ...m, x, y, w, h };
}

/** Pick an image, then drag boxes over the parts to hide. Each box becomes its own review item. */
export function OcclusionEditor({ draft, onChange, idPrefix }: Props) {
  const editorRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [drawing, setDrawing] = useState<{ x0: number; y0: number; x: number; y: number } | null>(null);
  const drag = useRef<{ id: string; mode: 'move' | Handle; x0: number; y0: number; start: Mask } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const stored = useImageUrl(draft.image?.url ? undefined : draft.image?.imageId);
  const url = draft.image?.url ?? (stored === 'missing' ? null : stored);

  async function takeFile(file: File | Blob | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('That file isn’t an image. Use a PNG, JPEG, WebP or GIF.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const image = await imageDraftFrom(file);
      onChange({ ...draft, image, masks: [] });
    } catch {
      setError('This image couldn’t be opened. Try saving it as PNG or JPEG first.');
    } finally {
      setLoading(false);
    }
  }

  // Ctrl+V anywhere pastes an image while there's none yet; not while typing in another text box. With an image, paste is left alone.
  const hasImage = !!draft.image;
  const takeRef = useRef(takeFile);
  takeRef.current = takeFile;
  useEffect(() => {
    if (hasImage) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') && !editorRef.current?.contains(target)) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
      if (!file) return;
      e.preventDefault();
      void takeRef.current(file);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [hasImage]);

  // The box menu closes on a click elsewhere.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: globalThis.PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    document.addEventListener('pointerdown', onDown);
    requestAnimationFrame(() =>
      (menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus(),
    );
    return () => document.removeEventListener('pointerdown', onDown);
  }, [menu]);

  const point = (e: PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    setDrawing({ x0: p.x, y0: p.y, x: p.x, y: p.y });
    setSelected(null);
  }

  function onMaskPointerDown(e: PointerEvent<HTMLSpanElement>, m: Mask) {
    e.stopPropagation();
    setSelected(m.id);
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = point(e);
    const handle = (e.target as HTMLElement).dataset.handle as Handle | undefined;
    drag.current = { id: m.id, mode: handle ?? 'move', x0: p.x, y0: p.y, start: m };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (d) {
      const p = point(e);
      const moved = dragged(d.start, d.mode, p.x - d.x0, p.y - d.y0);
      onChange({ ...draft, masks: draft.masks.map((m) => (m.id === d.id ? moved : m)) });
      return;
    }
    if (!drawing) return;
    const p = point(e);
    setDrawing({ ...drawing, x: p.x, y: p.y });
  }

  function onPointerUp() {
    if (drag.current) {
      drag.current = null;
      return;
    }
    if (!drawing) return;
    const mask: Mask = {
      id: uid(),
      x: Math.min(drawing.x0, drawing.x),
      y: Math.min(drawing.y0, drawing.y),
      w: Math.abs(drawing.x - drawing.x0),
      h: Math.abs(drawing.y - drawing.y0),
      color: 'blue',
    };
    setDrawing(null);
    if (mask.w < 0.015 || mask.h < 0.015) return;
    onChange({ ...draft, masks: [...draft.masks, mask] });
    setSelected(mask.id);
  }

  const removeMask = (id: string) => {
    onChange({ ...draft, masks: draft.masks.filter((m) => m.id !== id) });
    setSelected(null);
  };

  const addMask = () => {
    const mask: Mask = { id: uid(), x: 0.4, y: 0.4, w: 0.2, h: 0.12, color: 'blue' };
    onChange({ ...draft, masks: [...draft.masks, mask] });
    setSelected(mask.id);
    canvasRef.current?.focus();
  };

  /** Open the box menu at a point in the canvas (fractions), kept inside the editor. */
  function openMenu(id: string, fx: number, fy: number) {
    const canvas = canvasRef.current?.getBoundingClientRect();
    const editor = editorRef.current?.getBoundingClientRect();
    if (!canvas || !editor) return;
    const x = Math.min(canvas.left - editor.left + fx * canvas.width, editor.width - 208);
    const y = canvas.top - editor.top + fy * canvas.height;
    setSelected(id);
    setMenu({ id, x: Math.max(0, x), y });
  }

  function closeMenu() {
    setMenu(null);
    canvasRef.current?.focus();
  }

  function setColor(id: string, color: MaskColor) {
    onChange({ ...draft, masks: draft.masks.map((m) => (m.id === id ? { ...m, color } : m)) });
    closeMenu();
  }

  // Keyboard: arrows move the selected box, Shift+arrows resize it, Delete removes it, the menu key or Shift+F10 opens its menu.
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!selected) return;
    const box = draft.masks.find((m) => m.id === selected);
    if (box && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault();
      openMenu(box.id, box.x + box.w / 2, box.y + box.h / 2);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeMask(selected);
      return;
    }
    const step = 0.01;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!(e.key in d)) return;
    e.preventDefault();
    const [dx, dy] = d[e.key];
    onChange({
      ...draft,
      masks: draft.masks.map((m) => (m.id !== selected ? m : dragged(m, e.shiftKey ? 'se' : 'move', dx, dy))),
    });
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => items[(i + items.length) % items.length]?.focus();
    if (e.key === 'Escape') closeMenu();
    else if (e.key === 'Tab') setMenu(null);
    else if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else return;
    // Escape must not also reach a surrounding editor (a card being edited in a list closes on Escape).
    e.stopPropagation();
    if (e.key !== 'Tab') e.preventDefault();
  }

  if (!draft.image) {
    return (
      <div className="occl-editor" ref={editorRef}>
        <label
          className={`occl-pick${dragging ? ' is-dragging' : ''}`}
          onDragOver={(e: DragEvent) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            setDragging(false);
            takeFile(e.dataTransfer.files[0]);
          }}
        >
          <input type="file" accept="image/*" className="visually-hidden" onChange={(e) => takeFile(e.target.files?.[0])} />
          <ImagePlus size={22} aria-hidden="true" />
          <strong>{loading ? 'Opening image…' : 'Choose an image, drop one here, or paste it'}</strong>
          A diagram, map or labelled figure works best. You’ll draw boxes over the labels to hide them.
        </label>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  const live = drawing && {
    id: 'drawing',
    x: Math.min(drawing.x0, drawing.x),
    y: Math.min(drawing.y0, drawing.y),
    w: Math.abs(drawing.x - drawing.x0),
    h: Math.abs(drawing.y - drawing.y0),
  };
  const menuMask = menu && draft.masks.find((m) => m.id === menu.id);
  const menuIndex = menu ? draft.masks.findIndex((m) => m.id === menu.id) + 1 : 0;

  return (
    <div className="occl-editor" ref={editorRef}>
      <div className="occl-toolbar">
        <span id={`${idPrefix}-occl-help`}>
          Drag over each part to hide. Right-click a box to recolour or remove it. {draft.masks.length ? `${draft.masks.length} hidden.` : ''}
        </span>
        <div className="btn-row">
          <button type="button" className="btn btn-sm" onClick={addMask}>
            <Plus size={14} aria-hidden="true" />
            Add box
          </button>
          <label className="btn btn-sm">
            <input type="file" accept="image/*" className="visually-hidden" onChange={(e) => takeFile(e.target.files?.[0])} />
            <RefreshCw size={14} aria-hidden="true" />
            Change image
          </label>
        </div>
      </div>
      <div
        ref={canvasRef}
        className="occl-canvas"
        tabIndex={0}
        role="application"
        aria-label="Image with hidden areas. Select a box, then use arrow keys to move it, Shift and arrows to resize, Delete to remove, and the menu key or Shift F10 to change its colour."
        aria-describedby={`${idPrefix}-occl-help`}
        style={{ aspectRatio: `${draft.image.width} / ${draft.image.height}` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          setDrawing(null);
          drag.current = null;
        }}
        onKeyDown={onKeyDown}
      >
        {url ? <img src={url} alt="" /> : <div className="occl-loading skeleton" />}
        {draft.masks.map((m, i) => (
          <span
            key={m.id}
            className={`occl-mask${selected === m.id ? ' is-selected' : ''}`}
            style={maskStyle(m)}
            onPointerDown={(e) => onMaskPointerDown(e, m)}
            onContextMenu={(e) => {
              e.preventDefault();
              const r = canvasRef.current!.getBoundingClientRect();
              openMenu(m.id, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
            }}
          >
            <span className="occl-mask-label">{i + 1}</span>
            {selected === m.id && HANDLES.map((h) => <span key={h} className={`occl-handle is-${h}`} data-handle={h} aria-hidden="true" />)}
          </span>
        ))}
        {live && <span className="occl-mask is-drawing" style={maskStyle(live)} />}
      </div>
      {menu && menuMask && (
        <div
          ref={menuRef}
          className="occl-menu"
          role="menu"
          aria-label={`Box ${menuIndex}`}
          style={{ left: menu.x, top: menu.y }}
          onKeyDown={onMenuKeyDown}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div role="group" aria-labelledby={`${idPrefix}-occl-color`}>
            <p id={`${idPrefix}-occl-color`} className="occl-menu-head">
              Change color
            </p>
            {MASK_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="menuitemradio"
                aria-checked={(menuMask.color ?? 'blue') === c.id}
                tabIndex={-1}
                className="occl-menu-item"
                onClick={() => setColor(menuMask.id, c.id)}
              >
                <span className="occl-swatch" style={{ background: c.css }} aria-hidden="true" />
                {c.label}
              </button>
            ))}
          </div>
          <div role="separator" className="occl-menu-rule" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="occl-menu-item is-danger"
            onClick={() => {
              removeMask(menuMask.id);
              closeMenu();
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
            Remove box
          </button>
        </div>
      )}
      <div className="occl-toolbar">
        <fieldset className="chip-group">
          <legend className="visually-hidden">When studying</legend>
          {(
            [
              ['hide-one', 'Hide one, guess one'],
              ['hide-all', 'Hide all, guess one'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="chip">
              <input type="radio" name={`${idPrefix}-mode`} checked={draft.mode === mode} onChange={() => onChange({ ...draft, mode })} />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
