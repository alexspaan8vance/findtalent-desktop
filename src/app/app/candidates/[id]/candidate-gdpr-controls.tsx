'use client';

/**
 * Recruiter-facing GDPR controls for a single candidate:
 *   - Export data (GDPR Art.20): downloads the org-guarded JSON dump.
 *   - Delete candidate (GDPR Art.17): confirm-gated hard delete, then routes
 *     back to the candidates list.
 *
 * Both hit the org-guarded API routes under /api/candidates/[id]/. Destructive
 * delete is gated behind the shared danger confirm dialog; results surface via
 * the shared toast stack (ToastProvider is mounted in src/app/app/layout.tsx).
 */

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';

export function CandidateGdprControls({ candidateId }: { candidateId: string }) {
  const t = useTranslations('candidates');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { confirm, dialog } = useConfirm();
  const toast = useToast();

  function exportData() {
    // Anchor-style download; the route sets content-disposition: attachment.
    window.location.href = `/api/candidates/${candidateId}/export`;
    toast.success(t('exportStarted'));
  }

  async function onDeleteClick() {
    const ok = await confirm({
      title: t('deleteDialogTitle'),
      body: t('deleteDialogBody'),
      confirmLabel: t('deleteConfirmYes'),
      cancelLabel: t('deleteCancel'),
      danger: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const res = await fetch(`/api/candidates/${candidateId}/delete`, {
        method: 'POST',
      });
      if (res.ok) {
        toast.success(t('deleteSuccess'));
        router.push('/app/candidates');
        router.refresh();
        return;
      }
      toast.error(t('deleteError'));
    });
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={exportData}
          className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50"
        >
          {t('exportData')}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={onDeleteClick}
          className="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-40"
        >
          {pending ? t('deleteWorking') : t('deleteCandidate')}
        </button>
      </div>
      {dialog}
    </div>
  );
}
