import { describe, expect, it } from 'vitest';

import { pickMustHaveIndex } from '@/lib/eightvance/must-have';

// De skills van project "devoots" zoals ze op 30-08-2026 in de database stonden.
const DEVOOTS = [
  { name: 'Intercultural communications' },
  { name: 'Communication' },
  { name: 'Oral communication' },
  { name: 'Clear communication' },
  { name: 'Written communication' },
  { name: 'Roadmap (communications)' },
  { name: 'Interpersonal communications' },
  { name: 'DevOps Orchestration' },
  { name: 'Devops' },
  { name: 'Devops management' },
];

describe('pickMustHaveIndex', () => {
  it('kiest de skill die bij de functie hoort (de echte productiecasus)', () => {
    // Oud gedrag koos index 0 = "Intercultural communications" en hield van
    // 1440 talenten er 3 over.
    const i = pickMustHaveIndex(DEVOOTS, 'Devops');
    expect(DEVOOTS[i]!.name).toBe('Devops');
  });

  it('verkiest de brede term boven een specialisatie', () => {
    // "Devops" filtert minder hard weg dan "DevOps Orchestration".
    const i = pickMustHaveIndex(
      [{ name: 'DevOps Orchestration' }, { name: 'Devops management' }, { name: 'Devops' }],
      'Devops',
    );
    expect(i).toBe(2);
  });

  it('laat een eigen keuze van de gebruiker met rust', () => {
    const skills = [{ name: 'Communication' }, { name: 'Devops', must_have: true }];
    expect(pickMustHaveIndex(skills, 'Communication')).toBe(1);
  });

  it('valt terug op de eerste skill als de functienaam niets oplevert', () => {
    expect(pickMustHaveIndex(DEVOOTS, 'Lasser')).toBe(0);
  });

  it('valt terug op de eerste skill zonder functienaam', () => {
    expect(pickMustHaveIndex(DEVOOTS, null)).toBe(0);
    expect(pickMustHaveIndex(DEVOOTS, '   ')).toBe(0);
  });

  it('telt meervoudige overlap zwaarder dan een korte naam', () => {
    const i = pickMustHaveIndex(
      [{ name: 'Data' }, { name: 'Data engineering' }],
      'Data engineering',
    );
    expect(i).toBe(1);
  });

  it('negeert lege namen', () => {
    const i = pickMustHaveIndex([{ name: '' }, { name: null }, { name: 'Devops' }], 'Devops');
    expect(i).toBe(2);
  });

  it('geeft -1 bij een lege lijst', () => {
    expect(pickMustHaveIndex([], 'Devops')).toBe(-1);
  });
});
