import { test, expect } from '@playwright/test';

import { CUSTOMER, e2ePrisma, login } from './helpers';

test.describe('Billing UI', () => {
  test('choose-plan shows 3 tiers + extra credits', async ({ page }) => {
    await login(page, CUSTOMER);
    await page.goto('/billing/choose-plan');
    await expect(page.getByText('€99')).toBeVisible();
    await expect(page.getByText('€249')).toBeVisible();
    await expect(page.getByText('€499')).toBeVisible();
    await expect(page.getByText('€125')).toBeVisible();
    // Subscribe buttons enabled (plans seeded). NL label = "Abonneren".
    const subscribeButtons = page.getByRole('button', { name: /subscribe|abonneren/i });
    expect(await subscribeButtons.count()).toBeGreaterThanOrEqual(3);
  });

  // De pagina valt buiten de /app-layout en heeft dus geen navigatie. Zonder
  // deze uitweg is /billing/choose-plan een doodlopende straat voor een net
  // geverifieerd account — zeker wanneer Stripe niet is ingericht en elke
  // plan-knop disabled is. Vacatures plaatsen kost geen abonnement.
  test('choose-plan is te verlaten zonder abonnement', async ({ page }) => {
    await login(page, CUSTOMER);
    await page.goto('/billing/choose-plan');

    // Het kruisje rechtsboven.
    const kruisje = page.getByRole('link', { name: /sluiten en doorgaan|close and continue/i });
    await expect(kruisje).toBeVisible();

    // En de tekstlink onderaan, want een kaal kruisje wordt te vaak gemist.
    const tekstlink = page.getByRole('link', { name: /doorgaan zonder abonnement|continue without a plan/i });
    await expect(tekstlink).toBeVisible();

    await kruisje.click();
    await expect(page).toHaveURL(/\/app\/dashboard/);
  });

  // Wie geen abonnement neemt mag de abonnementspagina verlaten, maar moet er
  // periodiek weer aan herinnerd worden. De timing zelf zit in
  // tests/plan-nudge.test.ts; hier gaat het om het gedrag in de app: verschijnt
  // de banner, en overleeft het wegklikken een reload?
  test('herinnering zonder abonnement verschijnt en blijft weg na wegklikken', async ({ page }) => {
    const db = e2ePrisma();
    const dagenGeleden = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    try {
      await db.user.update({
        where: { email: CUSTOMER.email },
        data: { currentPlanId: null, planNudgeDismissedAt: null, createdAt: dagenGeleden(30) },
      });

      await login(page, CUSTOMER);
      await page.goto('/app/dashboard');

      const banner = page.getByText(/nog geen abonnement|no plan yet|noch kein abo/i);
      await expect(banner).toBeVisible();

      await page.getByRole('button', { name: /melding sluiten|dismiss notice|hinweis schlie/i }).click();
      await expect(banner).toBeHidden();

      // Het echte punt: dit moet een reload overleven, anders is het weer een
      // css-only truc die bij de volgende paginaweergave terugkomt.
      await page.reload();
      await expect(banner).toBeHidden();

      const na = await db.user.findUnique({
        where: { email: CUSTOMER.email },
        select: { planNudgeDismissedAt: true },
      });
      expect(na?.planNudgeDismissedAt).toBeTruthy();

      // En na het interval hoort hij terug te komen.
      await db.user.update({
        where: { email: CUSTOMER.email },
        data: { planNudgeDismissedAt: dagenGeleden(30) },
      });
      await page.reload();
      await expect(banner).toBeVisible();
    } finally {
      await db.$disconnect();
    }
  });

  test('settings shows credit balance and plan section', async ({ page }) => {
    await login(page, CUSTOMER);
    await page.goto('/app/settings');
    await expect(page.getByText(/credits/i).first()).toBeVisible();
    await expect(page.getByText(/plan/i).first()).toBeVisible();
  });

  test('account export endpoint returns JSON dump', async ({ page }) => {
    await login(page, CUSTOMER);
    const res = await page.request.get('/api/account/export');
    expect(res.status()).toBe(200);
    const json = (await res.json()) as { email?: string };
    expect(json.email).toBe(CUSTOMER.email);
  });
});
