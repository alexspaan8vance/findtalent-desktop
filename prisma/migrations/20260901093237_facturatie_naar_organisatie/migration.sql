/*
  Warnings:

  - You are about to drop the column `creditsBalance` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `creditsPeriodEnd` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `currentPlanId` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `planNudgeDismissedAt` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `purchasedCredits` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `stripeCustomerId` on the `User` table. All the data in the column will be lost.
  - You are about to drop the column `subscriptionStatus` on the `User` table. All the data in the column will be lost.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_CreditTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "refId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CreditTransaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CreditTransaction_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_CreditTransaction" ("createdAt", "delta", "id", "idempotencyKey", "reason", "refId", "userId") SELECT "createdAt", "delta", "id", "idempotencyKey", "reason", "refId", "userId" FROM "CreditTransaction";
DROP TABLE "CreditTransaction";
ALTER TABLE "new_CreditTransaction" RENAME TO "CreditTransaction";
CREATE UNIQUE INDEX "CreditTransaction_idempotencyKey_key" ON "CreditTransaction"("idempotencyKey");
CREATE INDEX "CreditTransaction_userId_createdAt_idx" ON "CreditTransaction"("userId", "createdAt");
CREATE INDEX "CreditTransaction_organizationId_createdAt_idx" ON "CreditTransaction"("organizationId", "createdAt");
CREATE TABLE "new_Organization" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmStageMoves" BOOLEAN NOT NULL DEFAULT true,
    "stripeCustomerId" TEXT,
    "currentPlanId" TEXT,
    "creditsBalance" INTEGER NOT NULL DEFAULT 0,
    "purchasedCredits" INTEGER NOT NULL DEFAULT 0,
    "creditsPeriodEnd" DATETIME,
    "subscriptionStatus" TEXT DEFAULT 'active',
    "planNudgeDismissedAt" DATETIME
);
INSERT INTO "new_Organization" ("confirmStageMoves", "createdAt", "id", "name") SELECT "confirmStageMoves", "createdAt", "id", "name" FROM "Organization";
DROP TABLE "Organization";
ALTER TABLE "new_Organization" RENAME TO "Organization";
CREATE UNIQUE INDEX "Organization_stripeCustomerId_key" ON "Organization"("stripeCustomerId");

-- ---------------------------------------------------------------------------
-- BACKFILL: facturatie van de gebruiker naar zijn organisatie.
--
-- Prisma genereert alleen DROP en zou alle saldi weggooien. Deze stap draait
-- terwijl de oude User-kolommen nog bestaan; de User-herbouw hieronder komt er
-- bewust NA.
--
-- Keuze per veld:
--   * abonnementsvelden -> die van de OWNER (bij gelijkspel de oudste account),
--     want een organisatie heeft er hooguit een;
--   * credits -> de SOM over alle leden, zodat niemand saldo kwijtraakt bij het
--     samenvoegen.
-- ---------------------------------------------------------------------------
UPDATE "Organization" SET
  "stripeCustomerId" = (
    SELECT u."stripeCustomerId" FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
    WHERE u."stripeCustomerId" IS NOT NULL
    ORDER BY CASE WHEN m."role" = 'OWNER' THEN 0 ELSE 1 END, u."createdAt" LIMIT 1
  ),
  "currentPlanId" = (
    SELECT u."currentPlanId" FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
    WHERE u."currentPlanId" IS NOT NULL
    ORDER BY CASE WHEN m."role" = 'OWNER' THEN 0 ELSE 1 END, u."createdAt" LIMIT 1
  ),
  "creditsPeriodEnd" = (
    SELECT u."creditsPeriodEnd" FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
    WHERE u."creditsPeriodEnd" IS NOT NULL
    ORDER BY CASE WHEN m."role" = 'OWNER' THEN 0 ELSE 1 END, u."createdAt" LIMIT 1
  ),
  "subscriptionStatus" = COALESCE((
    SELECT u."subscriptionStatus" FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
    WHERE u."subscriptionStatus" IS NOT NULL
    ORDER BY CASE WHEN m."role" = 'OWNER' THEN 0 ELSE 1 END, u."createdAt" LIMIT 1
  ), 'active'),
  "planNudgeDismissedAt" = (
    SELECT u."planNudgeDismissedAt" FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
    WHERE u."planNudgeDismissedAt" IS NOT NULL
    ORDER BY CASE WHEN m."role" = 'OWNER' THEN 0 ELSE 1 END, u."createdAt" LIMIT 1
  ),
  "creditsBalance" = COALESCE((
    SELECT SUM(u."creditsBalance") FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
  ), 0),
  "purchasedCredits" = COALESCE((
    SELECT SUM(u."purchasedCredits") FROM "User" u
    JOIN "OrganizationMember" m ON m."userId" = u."id" AND m."organizationId" = "Organization"."id"
  ), 0);
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'CUSTOMER',
    "candidatesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "emailVerifiedAt" DATETIME,
    "consentGivenAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" DATETIME,
    "organizationId" TEXT,
    CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("candidatesEnabled", "consentGivenAt", "createdAt", "email", "emailVerifiedAt", "id", "lastLoginAt", "name", "organizationId", "passwordHash", "role") SELECT "candidatesEnabled", "consentGivenAt", "createdAt", "email", "emailVerifiedAt", "id", "lastLoginAt", "name", "organizationId", "passwordHash", "role" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_organizationId_idx" ON "User"("organizationId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- Grootboekrijen krijgen de organisatie van de gebruiker die ze maakte.
UPDATE "CreditTransaction" SET "organizationId" = (
  SELECT u."organizationId" FROM "User" u WHERE u."id" = "CreditTransaction"."userId"
) WHERE "organizationId" IS NULL;
