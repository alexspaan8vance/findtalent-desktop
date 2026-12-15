'use client';

/**
 * Edit-pool credentials form. Lets an admin rotate the client id/secret and,
 * via "Test / re-detect", validate the (possibly new) credentials and re-detect
 * the companies + source slugs the creds can see. Leaving the secret blank
 * keeps the existing one. Server-side the action re-authenticates a rotated
 * secret before persisting.
 *
 * ALS-227: the company ID is an editable field and detection NEVER changes it
 * (or the own source) by itself. Ecosystem creds see a parent plus child
 * companies; the admin picks one from the list (name + id) or types the id.
 */

import { companyIdProblem } from '@/lib/eightvance/company-id-check';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { updateTenantCredsAction } from './actions';
// The detect ACTION + its TYPE come straight from the source module: a
// 'use server' file can't re-export them (re-export breaks the module).
import { detectVanceCredentialsAction, type DetectResult } from '../new/actions';
import type { DetectedCompany } from '@/lib/eightvance/client';

type Detected = {
  companies: DetectedCompany[];
  suggestedOwnSource: string | null;
};

export function EditCredsForm({
  tenantId,
  clientId: initialClientId,
  companyId: currentCompanyId,
  ownSourceSlug,
}: {
  tenantId: string;
  clientId: string;
  companyId: number;
  ownSourceSlug: string | null;
}): React.ReactElement {
  const router = useRouter();
  const [clientId, setClientId] = useState(initialClientId);
  const [secret, setSecret] = useState('');

  const [detecting, startDetect] = useTransition();
  const [saving, startSave] = useTransition();
  const [detectError, setDetectError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [detected, setDetected] = useState<Detected | null>(null);
  const [ownSource, setOwnSource] = useState(ownSourceSlug ?? '');
  const [companyIdInput, setCompanyIdInput] = useState(String(currentCompanyId));

  function onDetect(): void {
    setDetectError(null);
    setSaveMsg(null);
    startDetect(async () => {
      const res: DetectResult = await detectVanceCredentialsAction({
        eightvanceClientId: clientId,
        // Re-detect needs a secret; if the field is blank we can't re-auth here
        // (the stored secret is write-only), so require it for re-detection.
        eightvanceClientSecret: secret,
      });
      if (!res.ok) {
        setDetected(null);
        setDetectError(res.error);
        return;
      }
      // Show what was found; change nothing until the admin picks.
      setDetected({ companies: res.companies, suggestedOwnSource: res.suggestedOwnSource });
    });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    setSaveMsg(null);
    const fd = new FormData(e.currentTarget);
    fd.set('id', tenantId);
    // Only send what the admin actually changed.
    const typedId = companyIdInput.trim();
    if (typedId && typedId !== String(currentCompanyId)) fd.set('eightvanceCompanyId', typedId);
    else fd.delete('eightvanceCompanyId');
    const own = ownSource.trim();
    if (own && own !== (ownSourceSlug ?? '')) fd.set('ownSourceSlug', own);
    else fd.delete('ownSourceSlug');
    startSave(async () => {
      const res = await updateTenantCredsAction(fd);
      if (res.ok) {
        setSaveMsg({ ok: true, text: 'Credentials saved.' });
        setSecret('');
        router.refresh();
      } else {
        setSaveMsg({ ok: false, text: res.error });
      }
    });
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-4">
      <label className="block">
        <span className="text-xs font-medium text-zinc-700">8vance client ID</span>
        <input
          name="eightvanceClientId"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          required
          className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm"
        />
        {detected && <CompanyIdWarning companyId={companyIdInput} companies={detected.companies} />}
      </label>
      <label className="block">
        <span className="text-xs font-medium text-zinc-700">8vance client secret</span>
        <span className="ml-2 text-xs text-zinc-500">
          Leave blank to keep the current secret. Required to re-detect.
        </span>
        <input
          name="eightvanceClientSecret"
          type="password"
          placeholder="••••••••  (unchanged)"
          autoComplete="new-password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm"
        />
      </label>

      <label className="block">
        <span className="text-xs font-medium text-zinc-700">8vance company ID</span>
        <span className="ml-2 text-xs text-zinc-500">
          Your own company in 8vance. Detection never changes this by itself.
        </span>
        <input
          name="eightvanceCompanyId"
          inputMode="numeric"
          pattern="[0-9]+"
          value={companyIdInput}
          onChange={(e) => setCompanyIdInput(e.target.value.replace(/[^0-9]/g, ''))}
          required
          className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm"
        />
      </label>

      <div className="rounded-lg border border-zinc-200 bg-white p-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-zinc-600">
            Current company ID <span className="font-mono">{currentCompanyId}</span>
            {ownSourceSlug ? (
              <>
                {' · own source '}
                <span className="font-mono">{ownSourceSlug}</span>
              </>
            ) : null}
          </p>
          <button
            type="button"
            onClick={onDetect}
            disabled={secret.length === 0 || detecting}
            className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {detecting ? 'Testing…' : 'Test / re-detect'}
          </button>
        </div>

        {detectError && (
          <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
            {detectError}
          </p>
        )}

        {detected && (
          <div className="mt-2 space-y-2 text-xs">
            <p className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-700">
              Credentials valid. Found {detected.companies.length} compan
              {detected.companies.length === 1 ? 'y' : 'ies'}. Nothing is changed until you pick
              below and save.
            </p>
            {detected.companies.length > 1 && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-800">
                These credentials see several companies (an ecosystem). Pick YOUR company — the
                first one is not necessarily yours.
              </p>
            )}
            {detected.companies.length > 0 && (
              <table className="w-full text-left" data-testid="detected-companies">
                <thead className="text-zinc-500">
                  <tr>
                    <th className="py-1 font-medium">Company</th>
                    <th className="py-1 font-medium">ID</th>
                    <th className="py-1 font-medium">Sources</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {detected.companies.map((c) => (
                    <tr key={c.id} className="border-t border-zinc-100 align-top">
                      <td className="py-1 pr-2">{c.name ?? '(name unknown)'}</td>
                      <td className="py-1 pr-2 font-mono">{c.id}</td>
                      <td className="py-1 pr-2 font-mono">{c.sources.join(', ') || '—'}</td>
                      <td className="py-1 text-right">
                        <button
                          type="button"
                          onClick={() => setCompanyIdInput(String(c.id))}
                          className="rounded border border-zinc-300 px-2 py-0.5 hover:bg-zinc-50"
                        >
                          {companyIdInput === String(c.id) ? 'Selected' : 'Use'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <OwnSourcePicker
              companies={detected.companies}
              companyId={companyIdInput}
              value={ownSource}
              onChange={setOwnSource}
              suggested={detected.suggestedOwnSource}
            />
          </div>
        )}
      </div>

      <p className="text-xs text-zinc-500">
        The secret is re-encrypted (AES-256-GCM) and never shown again. A rotated
        secret is validated against 8vance before saving.
      </p>

      {saveMsg && (
        <p
          className={`rounded-md px-3 py-2 text-sm ${
            saveMsg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
          }`}
        >
          {saveMsg.text}
        </p>
      )}

      <button
        type="submit"
        disabled={saving}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
      >
        {saving ? 'Saving…' : 'Save credentials'}
      </button>
    </form>
  );
}

/**
 * Own-source choice: every detected source, labelled with its company (name +
 * id); the chosen company's sources first. No silent default — unless there is
 * exactly one unambiguous suggestion, the admin must pick.
 */
/**
 * Warn when the company ID (typed or stored) is not one the credentials can
 * see in /company/, or that company exposes no sources — a typo like 32675
 * vs 32575 otherwise only surfaces later as "Matchtaak mislukt".
 */
export function CompanyIdWarning({
  companyId,
  companies,
}: {
  companyId: string;
  companies: DetectedCompany[];
}): React.ReactElement | null {
  const problem = companyIdProblem(companyId, companies);
  if (!problem) return null;
  return (
    <p
      role="alert"
      data-testid="company-id-warning"
      className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700"
    >
      {problem === 'not_found'
        ? `Company ${companyId} not found at 8vance (niet gevonden bij 8vance): these credentials do not see it. Check for a typo and pick your company from the list above.`
        : `Company ${companyId} has no sources at 8vance (geen sources): matching will fail. Pick the company that owns your talent source.`}
    </p>
  );
}

export function OwnSourcePicker({
  companies,
  companyId,
  value,
  onChange,
  suggested,
}: {
  companies: DetectedCompany[];
  companyId: string;
  value: string;
  onChange: (v: string) => void;
  suggested: string | null;
}): React.ReactElement | null {
  const options = companies
    .slice()
    .sort((a, b) => Number(String(b.id) === companyId) - Number(String(a.id) === companyId))
    .flatMap((c) => c.sources.map((s) => ({ s, c })));
  if (options.length === 0) return null;
  const known = options.some((o) => o.s === value);
  return (
    <label className="block">
      <span className="font-medium text-zinc-700">Own source</span>
      <select
        name="ownSourcePick"
        value={known ? value : ''}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs"
      >
        <option value="">
          {value && !known ? `— keep current (${value}) —` : '— choose the source of YOUR company —'}
        </option>
        {options.map(({ s, c }) => (
          <option key={`${c.id}:${s}`} value={s}>
            {s} — {c.name ?? 'company'} ({c.id}){c.defaultSource === s ? ' (default)' : ''}{String(c.id) === companyId ? ' ✓' : ''}
            {s === suggested ? '  (suggested)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
