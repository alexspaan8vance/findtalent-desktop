import { test, expect } from '@playwright/test';

import { CUSTOMER, e2ePrisma, login } from './helpers';

/**
 * Regressie: de poller stopte met pollen.
 *
 * De polling-effect had `router` en `t` in zijn dependency-array. Beide
 * wisselen van identiteit bij elke render, dus React brak het effect af en
 * startte het opnieuw — waarna de `started`-guard hem meteen liet terugkeren
 * zonder een nieuwe poll te plannen. Gevolg: /status werd hooguit een keer
 * opgevraagd, het paneel bevroor op de eerst gelezen telling en settelde
 * nooit. Op productie stond een project daardoor "Bezig met matchen…" te
 * tonen terwijl de match server-side allang klaar was.
 *
 * Deze test bewaakt het gedrag dat toen ontbrak: er moet herhaaldelijk
 * gepollt worden, en het paneel moet verdwijnen zodra de pool settelt.
 */
test.describe('Match-poller', () => {
  test('pollt herhaaldelijk en settelt zodra de pool klaar is', async ({ page }) => {
    const db = e2ePrisma();
    try {
      const project = await db.project.findFirst({ select: { id: true } });
      const tenant = await db.tenant.findFirst({ select: { id: true } });
      if (!project || !tenant) test.skip();

      await db.projectPool.deleteMany({ where: { projectId: project!.id } });
      await db.projectPool.create({
        data: {
          projectId: project!.id,
          tenantId: tenant!.id,
          status: 'MATCHING',
          eightvanceTaskId: 'e2e-taak',
          matchStartedAt: new Date(),
        },
      });

      const polls: number[] = [];
      page.on('request', (r) => {
        if (r.url().includes('/status')) polls.push(Date.now());
      });

      await login(page, CUSTOMER);
      await page.goto(`/app/projects/${project!.id}/shortlist`);

      const paneel = page.getByRole('progressbar');
      await expect(paneel).toBeVisible();

      // De kern: blijven pollen. Vóór de fix bleef dit op 0 steken.
      await expect.poll(() => polls.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);

      // En afronden zodra de pool settelt.
      await db.projectPool.updateMany({
        where: { projectId: project!.id },
        data: { status: 'READY' },
      });
      await expect(paneel).toBeHidden({ timeout: 15_000 });
    } finally {
      await db.$disconnect();
    }
  });
});
