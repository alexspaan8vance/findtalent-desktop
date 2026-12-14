import { describe, expect, it } from 'vitest';

import { jobFingerprint } from '@/lib/eightvance/job-fingerprint';

const basis = {
  company: 34123,
  title: 'devoots',
  function_level: 31,
  function_name: 1234,
  status: 1,
  detailed_location: { city: 'Rotterdam', country: 'NL', language_code: 'en', latitude: '51.92', longitude: '4.47' },
  skills: [
    { skill: 1696667, proficiency_id: 25, must_have: true },
    { skill: 972839, proficiency_id: 25, must_have: false },
  ],
  languages: [],
  education_degrees: [],
};

describe('jobFingerprint', () => {
  it('is gelijk voor dezelfde criteria', () => {
    expect(jobFingerprint(basis)).toBe(jobFingerprint({ ...basis }));
  });

  it('negeert de volgorde van sleutels', () => {
    // Een ander opbouwvolgorde in de code mag geen nieuwe vacature opleveren.
    const omgedraaid = Object.fromEntries(Object.entries(basis).reverse());
    expect(jobFingerprint(omgedraaid)).toBe(jobFingerprint(basis));
  });

  it('behandelt een ontbrekend veld en undefined als hetzelfde', () => {
    expect(jobFingerprint({ ...basis, description: undefined })).toBe(jobFingerprint(basis));
  });

  it('verandert bij een andere titel', () => {
    expect(jobFingerprint({ ...basis, title: 'anders' })).not.toBe(jobFingerprint(basis));
  });

  it('verandert bij een andere locatie', () => {
    const loc = { ...basis.detailed_location, city: 'Eindhoven' };
    expect(jobFingerprint({ ...basis, detailed_location: loc })).not.toBe(jobFingerprint(basis));
  });

  it('verandert wanneer een skill erbij komt', () => {
    const skills = [...basis.skills, { skill: 999, proficiency_id: 25, must_have: false }];
    expect(jobFingerprint({ ...basis, skills })).not.toBe(jobFingerprint(basis));
  });

  it('verandert wanneer de HARDE EIS verschuift', () => {
    // Precies het geval uit de devoots-bug: dezelfde skills, andere must_have.
    const skills = [
      { skill: 1696667, proficiency_id: 25, must_have: false },
      { skill: 972839, proficiency_id: 25, must_have: true },
    ];
    expect(jobFingerprint({ ...basis, skills })).not.toBe(jobFingerprint(basis));
  });

  it('verandert wanneer de VOLGORDE van skills wijzigt', () => {
    // De volgorde bepaalt mede welke skill de harde eis wordt, dus die telt.
    const skills = [...basis.skills].reverse();
    expect(jobFingerprint({ ...basis, skills })).not.toBe(jobFingerprint(basis));
  });

  it('verandert bij een ander bedrijf', () => {
    expect(jobFingerprint({ ...basis, company: 999 })).not.toBe(jobFingerprint(basis));
  });
});
