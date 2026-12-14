'use client';

/**
 * Client-side credit operations for one user row on the admin Users page.
 *
 * Wraps the existing `adjustCreditsAction` / `refundCreditsAction` server
 * actions (unchanged) so a DESTRUCTIVE deduction (negative adjustment) is gated
 * behind the shared danger confirm dialog before it fires. Success / failure is
 * surfaced inline because the admin layout does not mount <ToastProvider>
 * (unlike the authed app layout). Once a ToastProvider wraps the admin shell,
 * this can switch to useToast() like the recruiter-facing controls.
 */

import { useState, useTransition } from 'react';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { adjustCreditsAction, refundCreditsAction } from './actions';

type Feedback = { kind: 'success' | 'error'; message: string } | null;

export function CreditOps({ userId }: { userId: string }) {
  const { confirm, dialog } = useConfirm();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Feedback>(null);

  function run(action: (fd: FormData) => Promise<void>, fd: FormData, okMsg: string) {
    setFeedback(null);
    startTransition(async () => {
      try {
        await action(fd);
        setFeedback({ kind: 'success', message: okMsg });
      } catch (err) {
        setFeedback({
          kind: 'error',
          message: err instanceof Error && err.message ? err.message : 'Operation failed.',
        });
      }
    });
  }

  async function onAdjust(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const amount = Number(fd.get('amount'));
    // Only the deduction (negative) is destructive — gate it behind confirm.
    if (amount < 0) {
      const ok = await confirm({
        title: 'Deduct credits?',
        body: `This removes ${Math.abs(amount)} subscription credit(s) from the user. This cannot be undone.`,
        confirmLabel: 'Deduct',
        cancelLabel: 'Cancel',
        danger: true,
      });
      if (!ok) return;
    }
    run(adjustCreditsAction, fd, amount < 0 ? 'Credits deducted.' : 'Credits granted.');
  }

  function onRefund(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    run(refundCreditsAction, new FormData(e.currentTarget), 'Pack credits refunded.');
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Adjust subscription credits (+ grant / − deduct). */}
      <form onSubmit={onAdjust} className="flex flex-col gap-1">
        <span className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
          Adjust subscription credits (+ or −)
        </span>
        <input type="hidden" name="userId" value={userId} />
        <div className="flex items-center gap-1.5">
          <input
            name="amount"
            type="number"
            placeholder="e.g. +5 or -2"
            title="Positive to grant, negative to deduct"
            className="w-28 rounded-md border border-zinc-300 px-2 py-1 text-xs"
            required
          />
          <input
            name="note"
            placeholder="reason (optional)"
            className="w-32 rounded-md border border-zinc-300 px-2 py-1 text-xs"
          />
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40"
          >
            Adjust
          </button>
        </div>
      </form>
      {/* Refund = add pack (purchased) credits back. */}
      <form onSubmit={onRefund} className="flex flex-col gap-1">
        <span className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
          Refund pack credits (+)
        </span>
        <input type="hidden" name="userId" value={userId} />
        <div className="flex items-center gap-1.5">
          <input
            name="amount"
            type="number"
            min={1}
            placeholder="e.g. 1"
            title="Number of pack credits to refund"
            className="w-28 rounded-md border border-zinc-300 px-2 py-1 text-xs"
            required
          />
          <input
            name="note"
            placeholder="reason (optional)"
            className="w-32 rounded-md border border-zinc-300 px-2 py-1 text-xs"
          />
          <input
            name="sessionId"
            placeholder="purchase/session id (optional)"
            title="Original Stripe purchase/session id — makes the refund idempotent (blocks a double refund of the same purchase)"
            className="w-44 rounded-md border border-zinc-300 px-2 py-1 text-xs"
          />
          <button
            type="submit"
            disabled={pending}
            className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-900 hover:bg-zinc-50 disabled:opacity-40"
          >
            Refund
          </button>
        </div>
      </form>
      {feedback ? (
        <p
          className={
            'text-xs ' + (feedback.kind === 'error' ? 'text-red-600' : 'text-emerald-600')
          }
        >
          {feedback.message}
        </p>
      ) : null}
      {dialog}
    </div>
  );
}
