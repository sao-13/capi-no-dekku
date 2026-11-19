import { useSyncExternalStore } from 'react';

export interface Toast {
  id: number;
  message: string;
  tone: 'default' | 'error';
  action?: { label: string; onClick: () => void };
  persistent?: boolean;
}

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/** `duration: 0` keeps the toast until it is dismissed. */
export function showToast(message: string, options: { tone?: Toast['tone']; action?: Toast['action']; duration?: number } = {}) {
  const persistent = options.duration === 0;
  const toast: Toast = { id: nextId++, message, tone: options.tone ?? 'default', action: options.action, persistent };
  const next = [...toasts, toast];
  // Keep at most 3, dropping the oldest timed toasts before any persistent one.
  while (next.length > 3) {
    const i = next.findIndex((t) => !t.persistent);
    next.splice(i === -1 ? 0 : i, 1);
  }
  toasts = next;
  emit();
  if (!persistent) window.setTimeout(() => dismissToast(toast.id), options.duration ?? (options.action ? 7000 : 4000));
}

export function useToasts() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => toasts,
  );
}
