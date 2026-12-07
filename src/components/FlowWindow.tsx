import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useSettings } from '../lib/settings';
import './FlowWindow.css';

export interface FlowWindowHandle {
  /** Shrink back toward the opener, then call onClose and return focus to it. */
  close: () => void;
}

interface Props {
  open: boolean;
  /** The button that opened the window: it pops out of it, shrinks back to it, and gets focus back. */
  opener: HTMLElement | null;
  /** The step on show. A new step slides in (forward from the right, back from the left). */
  step: string;
  direction: 1 | -1;
  /** A click on the scrim closes the window only on the first step, so a stray click can't lose answers. */
  scrimCloses: boolean;
  /** Id of the current step's heading. */
  labelledBy: string;
  /** Step width: 'narrow' (forms), 'medium' (one question), 'wide' (the four plans, the study plan window). */
  size: 'narrow' | 'medium' | 'wide' | 'plan';
  /** Where focus goes when the window closes, if not back to the opener. */
  returnFocus?: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  ref?: Ref<FlowWindowHandle>;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// Roving radios and the date grid's other days carry tabindex -1: Tab never stops on them.
const FOCUSABLE = ['button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])', 'textarea:not([disabled])', '[href]', '[tabindex]']
  .map((s) => `${s}:not([tabindex="-1"])`)
  .join(', ');
const visible = (el: HTMLElement) => !el.closest('[hidden]') && el.getClientRects().length > 0;

function offsetTo(from: DOMRect, to: DOMRect) {
  return { dx: from.left + from.width / 2 - (to.left + to.width / 2), dy: from.top + from.height / 2 - (to.top + to.height / 2) };
}

/**
 * One window that changes content, for the deck and plan flows. It pops out of its opener over a
 * blurred scrim and shrinks back on close (as the Pomodoro timer window does); between steps the
 * content slides and the window eases to the new size. Reduced motion and No fluff: no motion.
 */
export function FlowWindow({ open, opener, returnFocus, step, direction, scrimCloses, labelledBy, size, onClose, children, ref }: Props) {
  const { noFluff } = useSettings();
  const windowRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const fromRect = useRef<DOMRect | null>(null);
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  const lastStep = useRef(step);
  const [closing, setClosing] = useState(false);
  const motion = !noFluff && !reducedMotion();

  if (open && !openerRef.current) {
    openerRef.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    fromRect.current = opener?.getBoundingClientRect() ?? null;
  }

  const finish = useCallback(() => {
    const back = returnFocus ?? openerRef.current;
    openerRef.current = null;
    lastSize.current = null;
    setClosing(false);
    onClose();
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, [onClose, returnFocus]);

  const close = useCallback(() => {
    const win = windowRef.current;
    if (!win || closing) return;
    const back = openerRef.current;
    const from = back?.isConnected ? back.getBoundingClientRect() : fromRect.current;
    if (!motion || !from) return finish();
    setClosing(true);
    const { dx, dy } = offsetTo(from, win.getBoundingClientRect());
    scrimRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease', fill: 'forwards' });
    win.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(0.1)`, opacity: 0 }], {
      duration: 240,
      easing: 'cubic-bezier(0.5, 0, 0.75, 0)',
      fill: 'forwards',
    }).onfinish = finish;
  }, [closing, motion, finish]);

  useImperativeHandle(ref, () => ({ close }), [close]);

  // Closed by the parent (a finished flow): forget the opener without moving focus.
  useEffect(() => {
    if (open) return;
    openerRef.current = null;
    lastSize.current = null;
    setClosing(false);
  }, [open]);

  const focusStart = useCallback((preferField: boolean) => {
    const win = windowRef.current;
    if (!win) return;
    const pick = (selector: string) => [...win.querySelectorAll<HTMLElement>(selector)].find(visible);
    (preferField ? (pick('[data-autofocus]') ?? pick('[data-flow-heading]')) : pick('[data-flow-heading]'))?.focus({ preventScroll: true });
  }, []);

  // Pop out of the opener: grow from its spot with a small overshoot.
  useLayoutEffect(() => {
    if (!open) return;
    const win = windowRef.current;
    lastStep.current = step;
    focusStart(true);
    if (!win) return;
    const to = win.getBoundingClientRect();
    lastSize.current = { width: to.width, height: to.height };
    const from = fromRect.current;
    if (!motion || !from) return;
    const { dx, dy } = offsetTo(from, to);
    scrimRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease' });
    win.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(0.08)`, opacity: 0, offset: 0 },
        { opacity: 1, offset: 0.35 },
        { transform: 'translate(0, 0) scale(1.03)', opacity: 1, offset: 0.78 },
        { transform: 'none', opacity: 1, offset: 1 },
      ],
      { duration: 520, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    // Only when it opens.
  }, [open]);

  // A new step: slide the content in, ease the window to its new size, and move focus to the heading.
  useLayoutEffect(() => {
    if (!open || lastStep.current === step) return;
    lastStep.current = step;
    const win = windowRef.current;
    const content = contentRef.current;
    if (!win) return;
    const to = win.getBoundingClientRect();
    const from = lastSize.current;
    lastSize.current = { width: to.width, height: to.height };
    win.querySelector('.flow-scroll')?.scrollTo({ top: 0 });
    focusStart(false);
    if (!motion) return;
    content?.animate(
      [
        { transform: `translateX(${direction * 32}px)`, opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    if (from && (Math.abs(from.width - to.width) > 1 || Math.abs(from.height - to.height) > 1)) {
      win.animate(
        [
          { width: `${from.width}px`, height: `${from.height}px` },
          { width: `${to.width}px`, height: `${to.height}px` },
        ],
        { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    }
  }, [open, step, direction, motion, focusStart]);

  // Keep the remembered size current as content grows (errors, a picked file) without animating it.
  useEffect(() => {
    const win = windowRef.current;
    if (!open || !win || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (win.getAnimations().length) return;
      const r = win.getBoundingClientRect();
      lastSize.current = { width: r.width, height: r.height };
    });
    observer.observe(win);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Tab' && windowRef.current) {
        const items = [...windowRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const inside = windowRef.current.contains(document.activeElement);
        if (e.shiftKey && (document.activeElement === first || !inside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close]);

  if (!open) return null;
  return createPortal(
    <div className="flow-layer">
      <div ref={scrimRef} className="flow-scrim" onClick={scrimCloses && !closing ? close : undefined} aria-hidden="true" />
      <div ref={windowRef} className={`flow-window is-${size}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
        <div className="flow-scroll">
          <div ref={contentRef} className="flow-content">
            {children}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
