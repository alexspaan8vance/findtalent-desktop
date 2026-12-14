/**
 * Vingerafdruk van de criteria die naar 8vance gaan.
 *
 * Waarom dit bestaat: `updateProjectAction` wiste bij ELKE opslag het
 * `eightvanceJobId`, zodat de sync een verse vacature aanmaakte met de nieuwe
 * criteria. Dat is nodig — losse skills bijwerken kan niet, `DELETE
 * /job/{id}/skill/{n}/` geeft 403 — maar het gebeurde ook als er niets
 * inhoudelijks veranderde. Alleen op Opslaan klikken leverde al een nieuwe
 * vacature op, tussen de echte vacatures van de klant.
 *
 * Met een vingerafdruk over de exacte payload weet de sync of hermaken nodig
 * is. Gelijk = hergebruiken en alleen opnieuw matchen.
 */
import { createHash } from 'node:crypto';

/**
 * Stabiele JSON: sleutels alfabetisch, arrays in hun eigen volgorde.
 *
 * Zonder sortering zou een andere sleutelvolgorde in het payload-object een
 * andere hash geven en dus een overbodige vacature opleveren. Arrays worden
 * NIET gesorteerd: de volgorde van skills bepaalt mede welke de harde eis
 * wordt, dus die is betekenisvol.
 */
function stabiel(waarde: unknown): unknown {
  if (Array.isArray(waarde)) return waarde.map(stabiel);
  if (waarde && typeof waarde === 'object') {
    const uit: Record<string, unknown> = {};
    for (const sleutel of Object.keys(waarde as Record<string, unknown>).sort()) {
      const v = (waarde as Record<string, unknown>)[sleutel];
      // `undefined` overslaan: een ontbrekend veld en een veld dat expliciet
      // undefined is, horen dezelfde vacature op te leveren.
      if (v !== undefined) uit[sleutel] = stabiel(v);
    }
    return uit;
  }
  return waarde;
}

/** Hex-hash over de payload; gelijke criteria geven gelijke uitkomst. */
export function jobFingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(stabiel(payload))).digest('hex').slice(0, 32);
}
