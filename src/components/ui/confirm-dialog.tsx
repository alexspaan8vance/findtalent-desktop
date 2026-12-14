'use client';

/**
 * Shared confirmation modal + `useConfirm()` hook.
 *
 * Generalizes the pattern that previously lived inline as `ConfirmMoveDialog`
 * in the pipeline board: a centered modal with click-outside / Escape / Cancel
 * to abort and a focused confirm button. Adds a small focus trap so keyboard
 * users cannot Tab out of the dialog while it is open.
 *
 * Two ways to use it:
 *   1. Controlled: render <ConfirmDialog open ... /> yourself.
 *   2. Imperative: `const { confirm, dialog } = useConfirm();` then
 *      `if (await confirm({ title, body, confirmLabel })) { ...proceed }`.
 *      Render `{dialog}` once in the component tree.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export interface ConfirmOptions {
  title: string;
  /** Body text, or arbitrary node for richer content (e.g. a balance line). */
  body: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  /** Style the confirm button as a destructive action. Default false. */
  danger?: boolean;
}

interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): React.ReactElement | null {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    confirmRef.current?.focus();
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        onCancel();
        return;
      }
      // Minimal focus trap: keep Tab cycling inside the dialog's controls.
      if (e.key === 'Tab' && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        className="w-full max-w-sm rounded-2xl border border-[var(--ft-border)] bg-[var(--ft-surface)] p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-base font-semibold text-[var(--ft-ink)]">{title}</h2>
        <div className="mt-2 text-sm text-[var(--ft-muted)]">{body}</div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[var(--ft-border)] bg-[var(--ft-surface)] px-3 py-1.5 text-sm font-medium text-[var(--ft-ink)] transition hover:border-[var(--ft-border-strong)] hover:bg-[var(--ft-surface-2)]"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className={
              danger
                ? 'rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-red-700'
                : 'rounded-lg bg-[var(--ft-accent)] px-3 py-1.5 text-sm font-semibold text-white transition hover:opacity-90'
            }
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

/**
 * Imperative confirmation. Returns `confirm(opts)` returning a promise that
 * resolves true (confirmed) or false (cancelled), plus a `dialog` node to
 * render once. Only one confirmation is shown at a time.
 */
export function useConfirm(): {
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  dialog: React.ReactElement | null;
} {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback(
    (opts: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setPending({ ...opts, resolve });
      }),
    [],
  );

  const settle = useCallback(
    (ok: boolean) => {
      setPending((p) => {
        p?.resolve(ok);
        return null;
      });
    },
    [],
  );

  const dialog = pending ? (
    <ConfirmDialog
      open
      title={pending.title}
      body={pending.body}
      confirmLabel={pending.confirmLabel}
      cancelLabel={pending.cancelLabel}
      danger={pending.danger}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  ) : null;

  return { confirm, dialog };
}
