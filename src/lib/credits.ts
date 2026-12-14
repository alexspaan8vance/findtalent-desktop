import { Prisma } from "@prisma/client";

import { prisma } from "./db";
import { env } from "./env";
import { notify } from "./notifications/deliver";
import type { CreditReason } from "@prisma/client";

const BASE_URL = env.NEXTAUTH_URL ?? "http://localhost:3000";
/** Where the low-credit email + banner send users to top up. */
const BUY_CREDITS_URL = `${BASE_URL.replace(/\/$/, "")}/billing/choose-plan`;

/** At-or-below this many available credits we consider the user "low". */
export const LOW_CREDITS_THRESHOLD = 1;
/** Don't re-notify about low credits more than once per this window. */
const LOW_CREDITS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export class InsufficientCreditsError extends Error {
  constructor(message = "Insufficient credits") {
    super(message);
    this.name = "InsufficientCreditsError";
  }
}

/**
 * Anything that can run a query: the (extended) base client or the transaction
 * client it hands to `$transaction`. Derived from the extended client so the
 * `tx` callback arg — whose model methods carry the extension's arg types —
 * stays assignable after `prisma.$extends(candidatePiiExtension)`.
 */
type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Executor = TxClient | typeof prisma;

/**
 * Het lid dat verantwoordelijk is voor de facturatie: de eigenaar, en anders
 * het oudste lid.
 *
 * NIET sorteren op `role`. `OrgRole` staat in het schema als OWNER, MEMBER,
 * maar SQLite bewaart een enum als TEKST en sorteert dus alfabetisch — MEMBER
 * komt dan eerst. Een `orderBy: { role: "asc" }` kiest daardoor precies de
 * verkeerde persoon: grootboekrijen en aanmaningsmails belanden bij een
 * willekeurig teamlid in plaats van bij de accounthouder.
 */
export async function facturatieContact(
  db: Executor,
  organizationId: string
): Promise<string | null> {
  const eigenaar = await db.organizationMember.findFirst({
    where: { organizationId, role: "OWNER" },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  if (eigenaar) return eigenaar.userId;
  const willekeurig = await db.organizationMember.findFirst({
    where: { organizationId },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  return willekeurig?.userId ?? null;
}

/** Which credit bucket a grant lands in. */
export type GrantTarget = "subscription" | "purchased";

/**
 * Total spendable credits for an ORGANISATION. Subscription credits
 * (`creditsBalance`, use-it-or-lose-it) plus purchased pack credits
 * (`purchasedCredits`, roll-over).
 *
 * Sinds 2026-09-01 hangt het saldo aan de organisatie, niet aan de persoon:
 * projecten, shortlists en onthullingen zijn al teamgedeeld (een collega
 * hergebruikt een reveal gratis), dus een persoonlijk saldo mat alleen wie er
 * als eerste klikte.
 */
export function availableCredits(org: {
  creditsBalance: number;
  purchasedCredits: number;
}): number {
  return org.creditsBalance + org.purchasedCredits;
}

/**
 * Spend a single credit on the given executor. Draws from subscription
 * credits (`creditsBalance`) FIRST, then purchased pack credits
 * (`purchasedCredits`).
 *
 * Each decrement is a CONDITIONAL update (`>= 1`) so it's atomic without
 * relying on isolation level — two concurrent spends can't both pass a stale
 * read and overspend (the TOCTOU a read-then-write has on Postgres). Writes
 * the ledger entry too. Throws InsufficientCreditsError only when BOTH
 * buckets are exhausted.
 *
 * Pass a `tx` to spend as part of a larger transaction (e.g. credit + reveal
 * lock together), so a failure rolls back the spend automatically.
 */
export async function spendCreditOn(
  db: Executor,
  actor: { organizationId: string; userId: string },
  refId: string,
  reason: CreditReason = "REVEAL"
): Promise<void> {
  const { organizationId, userId } = actor;
  // Try subscription credits first (use-it-or-lose-it, so spend these before
  // they're reset at renewal).
  const sub = await db.organization.updateMany({
    where: { id: organizationId, creditsBalance: { gte: 1 } },
    data: { creditsBalance: { decrement: 1 } },
  });
  if (sub.count === 0) {
    // Fall back to purchased pack credits (roll-over).
    const pack = await db.organization.updateMany({
      where: { id: organizationId, purchasedCredits: { gte: 1 } },
      data: { purchasedCredits: { decrement: 1 } },
    });
    if (pack.count === 0) {
      const org = await db.organization.findUnique({
        where: { id: organizationId },
        select: { id: true },
      });
      if (!org) throw new Error(`Organization ${organizationId} not found`);
      throw new InsufficientCreditsError();
    }
  }
  // userId blijft erop staan: het saldo is van het team, maar wie de credit
  // uitgaf blijft zichtbaar in het grootboek.
  await db.creditTransaction.create({
    data: { organizationId, userId, delta: -1, reason, refId },
  });
}

/** Spend a single credit in its own transaction. */
export async function spendCredit(
  actor: { organizationId: string; userId: string },
  refId: string,
  reason: CreditReason = "REVEAL"
): Promise<void> {
  await prisma.$transaction((tx) => spendCreditOn(tx, actor, refId, reason));
  // Post-commit: warn the team if this spend dropped them to a low balance.
  // Guarded so a notification failure can never undo or surface from the spend.
  await maybeNotifyLowCredits(actor.organizationId);
}

/**
 * Grant credits and append a ledger entry, atomically.
 *
 * `target` decides the bucket:
 *   - "subscription" (default): `creditsBalance` — reset each period.
 *   - "purchased": `purchasedCredits` — never reset, rolls over.
 *
 * `idempotencyKey` (optional) makes the grant at-most-once across retries /
 * webhook re-runs: it's stored on the ledger row under a UNIQUE constraint, so a
 * duplicate grant collides (P2002) and is swallowed as a no-op. Pass a stable,
 * per-operation key (e.g. `purchase:<stripe_session_id>`) for anything a webhook
 * or Stripe retry could re-deliver.
 *
 * Returns `true` when the grant was applied, `false` when it was skipped because
 * the `idempotencyKey` was already used (already-applied — no double count).
 */
export async function grantCredits(
  organizationId: string,
  amount: number,
  refId: string | null,
  reason: CreditReason,
  target: GrantTarget = "subscription",
  idempotencyKey?: string | null
): Promise<boolean> {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("grantCredits: amount must be a positive integer");
  }
  try {
    await prisma.$transaction(async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { id: true },
      });
      if (!org) {
        throw new Error(`Organization ${organizationId} not found`);
      }
      // Een storting (abonnement, aankoop) heeft geen handelende persoon; het
      // grootboek eist er wel een. We rekenen hem toe aan de eigenaar — dat is
      // de accounthouder die betaalt. Valt die weg, dan het oudste lid.
      const toegerekend = await facturatieContact(tx, organizationId);
      if (!toegerekend) {
        throw new Error(`Organization ${organizationId} has no members`);
      }
      // Write the ledger row FIRST so a duplicate `idempotencyKey` aborts the
      // whole transaction (P2002) BEFORE the balance is touched — a re-run is
      // then a clean no-op instead of a double count.
      await tx.creditTransaction.create({
        data: {
          organizationId,
          userId: toegerekend,
          delta: amount,
          reason,
          refId: refId ?? undefined,
          idempotencyKey: idempotencyKey ?? undefined,
        },
      });
      await tx.organization.update({
        where: { id: organizationId },
        data:
          target === "purchased"
            ? { purchasedCredits: { increment: amount } }
            : { creditsBalance: { increment: amount } },
      });
    });
    return true;
  } catch (err) {
    // A unique-constraint hit on a provided idempotencyKey means this exact
    // grant already landed (a webhook re-run / Stripe retry). Swallow it so the
    // operation stays at-most-once; anything else propagates.
    if (
      idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * Fire a `low_credits` notification (in-app + email) when the user is at or
 * below {@link LOW_CREDITS_THRESHOLD} available credits AND we haven't already
 * sent one in the last 7 days (anti-spam). Safe to call after any spend: it
 * never throws — a notification problem must not break the credit operation
 * that triggered it.
 */
export async function maybeNotifyLowCredits(organizationId: string): Promise<void> {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { creditsBalance: true, purchasedCredits: true, name: true },
    });
    if (!org) return;

    const credits = availableCredits(org);
    if (credits > LOW_CREDITS_THRESHOLD) return;

    // De melding gaat naar de eigenaar: die houdt het abonnement aan en kan
    // bijkopen. Bij gelijkspel het oudste lid.
    const ontvangerId = await facturatieContact(prisma, organizationId);
    if (!ontvangerId) return;
    const ontvanger = await prisma.user.findUnique({
      where: { id: ontvangerId },
      select: { id: true, name: true },
    });
    if (!ontvanger) return;

    // Anti-spam: skip if a low_credits notification went out recently.
    const since = new Date(Date.now() - LOW_CREDITS_COOLDOWN_MS);
    const recent = await prisma.notification.findFirst({
      where: { userId: ontvanger.id, type: "low_credits", createdAt: { gte: since } },
      select: { id: true },
    });
    if (recent) return;

    await notify({
      userId: ontvanger.id,
      type: "low_credits",
      payload: { credits },
      email: {
        templateKey: "low_credits",
        vars: {
          userName: ontvanger.name ?? "",
          orgName: org.name,
          credits,
          link: BUY_CREDITS_URL,
        },
      },
    });
  } catch {
    // Swallow: low-credit notification is advisory and must never break a spend.
  }
}

/** A single ledger row for display (delta with running balance applied). */
export interface LedgerEntry {
  id: string;
  createdAt: Date;
  delta: number;
  reason: CreditReason;
  refId: string | null;
  /** Running available-credit balance AFTER this entry (oldest-to-newest). */
  balance: number;
}

/**
 * Return the user's credit ledger, newest first, capped at `limit` (default
 * 100). A running balance is computed across the returned window: the most
 * recent entry's running balance equals the user's current available credits,
 * and each older entry shows the balance as of that point in the window.
 */
export async function getCreditLedger(
  organizationId: string,
  limit = 100
): Promise<{ entries: LedgerEntry[]; currentBalance: number }> {
  const [org, rows] = await Promise.all([
    prisma.organization.findUnique({
      where: { id: organizationId },
      select: { creditsBalance: true, purchasedCredits: true },
    }),
    prisma.creditTransaction.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: Math.max(1, Math.min(limit, 500)),
      select: { id: true, createdAt: true, delta: true, reason: true, refId: true },
    }),
  ]);

  const currentBalance = org ? availableCredits(org) : 0;

  // Walk newest -> oldest. The newest row's post-balance is the current
  // balance; each step back subtracts that row's delta to get the prior state.
  let running = currentBalance;
  const entries: LedgerEntry[] = rows.map((r) => {
    const balance = running;
    running -= r.delta;
    return { ...r, balance };
  });

  return { entries, currentBalance };
}
