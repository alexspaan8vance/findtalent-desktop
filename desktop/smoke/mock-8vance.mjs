#!/usr/bin/env node
/**
 * Mock of the 8vance PUBLIC API (`/public/v1`) for the desktop smoke test.
 *
 * Self-contained (node:http, no deps), synthetic data only — NEVER talks to a
 * real 8vance host. Response shapes are derived from what the app's client code
 * actually reads (src/lib/eightvance/**) and from the unit-test fixtures in
 * tests/ — each route below cites the consumer it satisfies.
 *
 * Env:
 *   PORT              listen port (default 4010), bound on 127.0.0.1
 *   MOCK_CLIENT_ID    accepted client id     (default "mock-client")
 *   MOCK_CLIENT_SECRET accepted client secret (default "mock-secret")
 *
 * Every request is logged as one line: `[mock-8vance] METHOD /path?query -> status`.
 * Unknown routes answer 404 JSON and log a loud `!!! UNHANDLED` line so gaps in
 * the mock are visible in CI output.
 *
 * Out-of-band helper (NOT part of the 8vance contract): `GET /__mock/stats`
 * returns per-route hit counters so the smoke spec can assert the REAL sync
 * match path ran (`POST /match/talent/` → 200) and not the local fallback ranker.
 */

import http from 'node:http';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT || 4010);
const BASE = '/public/v1';
const CLIENT_ID = process.env.MOCK_CLIENT_ID || 'mock-client';
const CLIENT_SECRET = process.env.MOCK_CLIENT_SECRET || 'mock-secret';

// One synthetic company. The app's CompanyIdGate (client.ts gateResponseShape)
// rejects any response whose `company`/`company_id` differs from the tenant's
// detected company id, so every row below uses this single id.
// MOCK_SCENARIO=bob: realistic ecosystem repro (ALS-227 dry-run). The creds see
// a PARENT company plus children; /company/ lists a child FIRST and the first
// talent belongs to a child (as seen live); the parent has 7 sources; talents
// live in Oost-Groningen; one talent carries an absurd score (1e149).
const SCENARIO = process.env.MOCK_SCENARIO || 'default';
const BOB = SCENARIO === 'bob';
const CHILD_ID = 32576;
const COMPANY_ID = BOB ? 32575 : 990001;
// Own source slug (first non-feed slug → VanceClient.pickOwnSource / source-resolver).
const OWN_SOURCE = BOB ? 'parent_ecosysteem' : 'mock_talent_pool';
// A feed-looking slug, so the own-vs-feed split in pickOwnSource is exercised.
// bob: the JobDigger feed slug, at parent level.
const FEED_SOURCE = BOB ? 'OnlineVacaturesNL' : 'public_vacancies_mock';
const EXTRA_SOURCES = BOB ? ['parent_drenthe', 'child_one_pool', 'child_two_pool', 'c_level', 'default'] : [];
// Parent + 4 children (live ids, neutral names). A child is listed FIRST.
const COMPANIES = BOB
  ? [
      { id: CHILD_ID, name: 'Child One BV', sources: ['c level executives'] },
      { id: COMPANY_ID, name: 'Parent Ecosystem BV', sources: [OWN_SOURCE, FEED_SOURCE, ...EXTRA_SOURCES] },
      { id: 32577, name: 'Child Two BV', sources: ['child_two'] },
      { id: 32755, name: 'Child Three BV', sources: [] },
      { id: 34040, name: 'Child Four BV', sources: ['child_four'] },
    ]
  : null;
// Oost-Groningen: 60-120 km from a Zwolle / Assen / Groningen vacancy.
const OOST_GRONINGEN = [
  ['Winschoten', '53.1440', '7.0350'],
  ['Stadskanaal', '52.9890', '6.9500'],
  ['Ter Apel', '52.8760', '7.0700'],
  ['Veendam', '53.1060', '6.8770'],
  ['Oude Pekela', '53.1040', '7.0090'],
  ['Musselkanaal', '52.9330', '7.0130'],
  ['Delfzijl', '53.3300', '6.9180'],
  ['Appingedam', '53.3210', '6.8580'],
];

// ---------------------------------------------------------------------------
// Synthetic reference data
// ---------------------------------------------------------------------------

// /resources/skill/ rows: {id, name, language_code, extra_data}. extra_data
// drives classifySkill (client-helpers.ts): soft_transferrable → soft,
// domain_specific → hard, neither → knowledge.
const SOFT = { soft_transferrable: true, domain_specific: false };
const HARD = { soft_transferrable: false, domain_specific: true };
const KNOW = { soft_transferrable: false, domain_specific: false };
const SKILLS = [
  [810001, 'Project management', KNOW],
  [810002, 'Communication', SOFT],
  [810003, 'Software testing', HARD],
  [810004, 'Software development', HARD],
  [810005, 'JavaScript', HARD],
  [810006, 'TypeScript', HARD],
  [810007, 'SQL', HARD],
  [810008, 'Teamwork', SOFT],
  [810009, 'Leadership', SOFT],
  [810010, 'Problem solving', SOFT],
  [810011, 'Agile methodology', KNOW],
  [810012, 'Quality management', KNOW],
  [810013, 'Data analysis', HARD],
  [810014, 'Software architecture', HARD],
  [810015, 'Process improvement', KNOW],
  [810016, 'Stakeholder management', KNOW],
].map(([id, name, extra_data]) => ({ id, name, language_code: 'en', extra_data }));
const SKILL_BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

// /resources/function-name/ rows: {id, name, language_code} (searchFunctionNames
// → localeDedupe + rankByRelevance read exactly these).
const FUNCTION_NAMES = [
  { id: 820001, name: 'Software developer', language_code: 'en' },
  { id: 820001, name: 'Softwareontwikkelaar', language_code: 'nl' },
  { id: 820002, name: 'Software tester', language_code: 'en' },
  { id: 820002, name: 'Softwaretester', language_code: 'nl' },
  { id: 820003, name: 'Project manager', language_code: 'en' },
  { id: 820003, name: 'Projectmanager', language_code: 'nl' },
];

// /resources/function-level/ rows (listFunctionLevels → mapReferenceList reads
// id + refLabel(name) + language_code). 8vance ids are 29..36 (job-sync.ts).
const FUNCTION_LEVELS = [
  [29, 'Working under supervision', 'Werkt onder begeleiding'],
  [30, 'Working semi-independently', 'Werkt deels zelfstandig'],
  [31, 'Working independently', 'Werkt zelfstandig'],
  [32, 'Experienced professional', 'Ervaren professional'],
  [33, 'Senior professional', 'Senior professional'],
  [34, 'Team lead', 'Teamleider'],
  [35, 'Manager', 'Manager'],
  [36, 'Director', 'Directeur'],
].flatMap(([id, en, nl]) => [
  { id, name: en, language_code: 'en' },
  { id, name: nl, language_code: 'nl' },
]);

// /resources/language/ rows (listLanguages → mapReferenceList; the wizard
// pre-selects the row named "Dutch"/"Nederlands").
const LANGUAGES = [
  { id: 830001, name: 'Dutch', language_code: 'en' },
  { id: 830002, name: 'English', language_code: 'en' },
  { id: 830003, name: 'German', language_code: 'en' },
  { id: 830001, name: 'Nederlands', language_code: 'nl' },
  { id: 830002, name: 'Engels', language_code: 'nl' },
  { id: 830003, name: 'Duits', language_code: 'nl' },
];

// /resources/education-degree/ rows (listEducationDegrees → mapReferenceList,
// refLabel prefers `phrase`).
const EDUCATION_DEGREES = [
  { id: 840001, phrase: 'Secondary vocational education', language_code: 'en' },
  { id: 840002, phrase: 'Bachelor', language_code: 'en' },
  { id: 840003, phrase: 'Master', language_code: 'en' },
];

// ---------------------------------------------------------------------------
// Synthetic talent pool (ids 900001..900008)
// ---------------------------------------------------------------------------
const TALENTS = Array.from({ length: 8 }, (_, i) => {
  const id = 900001 + i;
  // Every talent shares the first three catalog skills (what the spec picks),
  // plus a rotating extra pair so scores/skill sets differ per talent.
  const skillIds = [810001, 810002, 810003, SKILLS[3 + (i % 10)].id, SKILLS[4 + (i % 10)].id];
  return {
    id,
    first_name: 'Mock',
    last_name: `Talent ${id}`,
    email: `talent${id}@example.invalid`,
    phone: '+31000000000',
    // 0..100 scale (hydrate tests use 90-i); bob: one absurd upstream score.
    score: BOB && i === 2 ? 1e149 : 92 - i * 4,
    companyId: BOB && i === 0 ? CHILD_ID : COMPANY_ID,
    place: BOB ? OOST_GRONINGEN[i % OOST_GRONINGEN.length] : ['Utrecht', '52.0907', '5.1214'],
    skillIds: [...new Set(skillIds)],
  };
});
const TALENT_BY_ID = new Map(TALENTS.map((t) => [t.id, t]));

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------
const tokens = new Set();
const jobs = new Map(); // id → {id, ..., skills: [], languages: [], degrees: []}
let nextJobId = 700001;
let nextRowId = 1;
const stats = {}; // "METHOD /route-pattern status" → count

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function send(res, status, body, extraHeaders = {}) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(json),
    ...extraHeaders,
  });
  res.end(json);
}

/** DRF envelope `{count, next, previous, results}` — unwrapPaginated (client-helpers.ts). */
function paginate(rows, url) {
  const pageSize = Math.max(1, Math.min(100, Number(url.searchParams.get('page_size')) || 25));
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const start = (page - 1) * pageSize;
  const slice = rows.slice(start, start + pageSize);
  const link = (p) => {
    const u = new URL(url.href);
    u.searchParams.set('page', String(p));
    return u.href;
  };
  return {
    count: rows.length,
    next: start + pageSize < rows.length ? link(page + 1) : null,
    previous: page > 1 ? link(page - 1) : null,
    results: slice,
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
  });
}

const ci = (s) => String(s ?? '').toLowerCase();
const isLatLonString = (v) => typeof v === 'string' && /^-?\d+(\.\d{1,4})?$/.test(v);

function talentSkillRows(t) {
  return t.skillIds.map((sid, idx) => ({
    id: t.id * 10 + idx, // junction id
    skill: sid,
    skill_name: SKILL_BY_ID.get(sid)?.name,
    proficiency_id: 25,
    must_have: false,
    experience: 3,
  }));
}

// ---------------------------------------------------------------------------
// Routes. Each: [method, regex on path (relative to BASE), handler, pattern-label]
// ---------------------------------------------------------------------------
const routes = [];
const route = (method, re, label, handler) => routes.push({ method, re, label, handler });

// --- Auth ------------------------------------------------------------------
// auth.ts doRefresh: POST {base}/auth/token/client/ JSON {client_id, client_secret};
// reads `access_token` (OAuth2 shape, MATCH-26858) or legacy `access`.
route('POST', /^\/auth\/token\/client\/$/, '/auth/token/client/', async ({ body }) => {
  if (!body || body.client_id !== CLIENT_ID || body.client_secret !== CLIENT_SECRET) {
    return [401, { detail: 'Invalid client credentials.' }];
  }
  const tok = `mock-${randomBytes(12).toString('hex')}`;
  tokens.add(tok);
  return [200, { access_token: tok, token_type: 'Bearer', expires_in: 600 }];
});

// --- Detection (admin pool setup) -------------------------------------------
// client.ts detectContext tries GET /company/?page_size=1 first and tolerates
// any failure ("No /company/ endpoint (or not permitted)"). We answer 404 on
// purpose so the canonical talent-derived company id path is exercised.
route('GET', /^\/company\/$/, '/company/', async ({ url }) =>
  COMPANIES
    ? [200, paginate(COMPANIES.map(({ id, name }) => ({ id, name })), url)]
    : [404, { detail: 'Not found.' }],
);

// client.ts detectContext: GET /company/{id}/sources/ → array or {results} of
// strings or {name}; first non-feed slug becomes the pool's own source.
route('GET', /^\/company\/(\d+)\/sources\/$/, '/company/{id}/sources/', async ({ m }) => {
  if (COMPANIES) {
    const c = COMPANIES.find((x) => x.id === Number(m[1]));
    // Live 8vance shape: link rows with a nested source + is_default.
    return c
      ? [
          200,
          c.sources.map((name, i) => ({
            id: 1000 + i,
            source: { id: 700 + i, name, display_name: name, accepted_types: name === FEED_SOURCE ? ['job'] : ['talent', 'job'] },
            company: c.id,
            is_default: c.id === COMPANY_ID && name === OWN_SOURCE,
          })),
        ]
      : [404, { detail: 'Not found.' }];
  }
  if (Number(m[1]) !== COMPANY_ID) return [404, { detail: 'Not found.' }];
  return [200, [{ name: OWN_SOURCE }, { name: FEED_SOURCE }]];
});

// GET /talent/?page=&page_size=  — consumers:
//  - client.ts detectContext (rows[0].company_id + rows[0].id)
//  - client.ts listTalentIds (source-resolver, fallback ranker): `id` number + `next` string
//  - talent.ts listPage (id, first_name/last_name/full_name, email, count, next)
route('GET', /^\/talent\/$/, '/talent/', async ({ url }) => {
  const rows = TALENTS.map((t) => ({
    id: t.id,
    company_id: t.companyId,
    first_name: t.first_name,
    last_name: t.last_name,
    email: t.email,
  }));
  return [200, paginate(rows, url)];
});

// talent.ts getSources: GET /talent/{id}/sources/ → rows of {name: slug}.
// Used by detectContext fallback + source-resolver resolveOwnSourceSlug.
route('GET', /^\/talent\/(\d+)\/sources\/$/, '/talent/{id}/sources/', async ({ m }) => {
  const tt = TALENT_BY_ID.get(Number(m[1]));
  if (!tt) return [404, { detail: 'Not found.' }];
  if (BOB && tt.companyId === CHILD_ID) return [200, [{ name: 'c level executives' }]];
  return [200, [{ name: OWN_SOURCE }, { name: FEED_SOURCE }]];
});

// --- Talent reads (hydrate.ts loadRawTalent / enrichMatch → toRawTalent) -----
// talent.ts getProfile: GET /talent/{id}/ → TalentProfile. toRawTalent reads
// first_name, last_name, email, phone, function_name, function_level,
// total_years_experience, hours_per_week, start_date, score.
route('GET', /^\/talent\/(\d+)\/$/, '/talent/{id}/', async ({ m }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [
    200,
    {
      id: t.id,
      company_id: t.companyId,
      first_name: t.first_name,
      last_name: t.last_name,
      email: t.email,
      phone: t.phone,
      function_name: 'Software developer',
      function_level: 31,
      total_years_experience: 4 + (t.id % 5),
      hours_per_week: 40,
      start_date: null,
      participate_in_matching: true,
    },
  ];
});

// talent.ts getSkills (paginated): rows {id (junction), skill (taxonomy id),
// skill_name, proficiency_id}. toRawTalent reads skill/skill_name/proficiency_id.
route('GET', /^\/talent\/(\d+)\/skill\/$/, '/talent/{id}/skill/', async ({ m, url }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [200, paginate(talentSkillRows(t), url)];
});

// talent.ts getLocation: SINGLE object (not a list). toRawTalent reads city,
// country, region, latitude, longitude (strings, Number()-parsed).
route('GET', /^\/talent\/(\d+)\/location\/$/, '/talent/{id}/location/', async ({ m }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [
    200,
    {
      id: t.id,
      city: t.place[0],
      country: 'Nederland',
      region: BOB ? 'Groningen' : 'Utrecht',
      language_code: 'nl',
      latitude: t.place[1],
      longitude: t.place[2],
    },
  ];
});

// talent.ts getExperience (paginated) — enrichMatch (detail page) reads
// function_title/title, company_name, start_date, end_date, current_job.
route('GET', /^\/talent\/(\d+)\/job-experience\/$/, '/talent/{id}/job-experience/', async ({ m, url }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [
    200,
    paginate(
      [
        {
          id: t.id * 10,
          function_title: 'Software developer',
          company_name: 'Example Employer BV',
          start_date: '2019-01-01',
          end_date: null,
          current_job: true,
        },
      ],
      url,
    ),
  ];
});

// talent.ts getEducation (paginated) — enrichMatch reads degree.phrase,
// education_type, school, end_date.
route('GET', /^\/talent\/(\d+)\/education\/$/, '/talent/{id}/education/', async ({ m, url }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [
    200,
    paginate(
      [
        {
          id: t.id * 10,
          degree: { id: 840002, phrase: 'Bachelor' },
          education_type: 'Computer science',
          school: 'Example University',
          end_date: '2018-07-01',
        },
      ],
      url,
    ),
  ];
});

// talent.ts getLanguages (paginated) — enrichMatch reads language_name,
// language, speak_level/proficiency_id.
route('GET', /^\/talent\/(\d+)\/language\/$/, '/talent/{id}/language/', async ({ m, url }) => {
  const t = TALENT_BY_ID.get(Number(m[1]));
  if (!t) return [404, { detail: 'Not found.' }];
  return [
    200,
    paginate(
      [
        { id: t.id * 10, language: 830001, language_name: 'Dutch', speak_level: 5 },
        { id: t.id * 10 + 1, language: 830002, language_name: 'English', speak_level: 4 },
      ],
      url,
    ),
  ];
});

// --- Reference data (api/refdata/* → resources.ts) ---------------------------
// resources.ts searchSkills (?q, page, page_size; no lang), suggestSkills
// (?q, page, page_size=100, lang), resolveSkills (?q, page_size=3),
// resolveSkillNamesByIds (?id, lang). Rows: {id, name, language_code, extra_data}.
// Real API hard-requires `q` (resources.ts suggestSkills comment) → 400 without
// q; an `id` lookup is accepted for resolveSkillNamesByIds.
route('GET', /^\/resources\/skill\/$/, '/resources/skill/', async ({ url }) => {
  const q = url.searchParams.get('q');
  const id = url.searchParams.get('id');
  const lang = url.searchParams.get('lang');
  if (id) return [200, paginate(SKILLS.filter((s) => s.id === Number(id)), url)];
  if (!q) return [400, { q: ['This query parameter is required.'] }];
  const rows = SKILLS.filter(
    (s) => ci(s.name).includes(ci(q)) && (!lang || s.language_code === ci(lang)),
  );
  return [200, paginate(rows, url)];
});

// resources.ts searchFunctionNames (?q, page_size=25) / resolveFunctionName.
route('GET', /^\/resources\/function-name\/$/, '/resources/function-name/', async ({ url }) => {
  const q = url.searchParams.get('q');
  if (!q) return [400, { q: ['This query parameter is required.'] }];
  return [200, paginate(FUNCTION_NAMES.filter((f) => ci(f.name).includes(ci(q))), url)];
});

// resources.ts listFunctionLevels → client.ts paginated (page_size=100, page=N).
route('GET', /^\/resources\/function-level\/$/, '/resources/function-level/', async ({ url }) => [
  200,
  paginate(FUNCTION_LEVELS, url),
]);

// resources.ts listLanguages / resolveLanguage → paginated.
route('GET', /^\/resources\/language\/$/, '/resources/language/', async ({ url }) => [
  200,
  paginate(LANGUAGES, url),
]);

// resources.ts listEducationDegrees → paginated.
route('GET', /^\/resources\/education-degree\/$/, '/resources/education-degree/', async ({ url }) => [
  200,
  paginate(EDUCATION_DEGREES, url),
]);

// --- Job create (job-sync.ts syncProjectToVance → job.ts create) -------------
// POST /job/ wire body {title, company, function_name:int, function_level,
// status, detailed_location{city,country,language_code,latitude:str,longitude:str}}.
// Response must be a record with numeric `id` (else create throws).
route('POST', /^\/job\/$/, '/job/', async ({ body }) => {
  const errs = {};
  if (!body || typeof body !== 'object') return [400, { detail: 'JSON body required.' }];
  if (!body.title) errs.title = ['This field is required.'];
  if (body.company !== COMPANY_ID) errs.company = ['Invalid company.'];
  if (!Number.isInteger(body.function_name)) errs.function_name = ['A valid integer is required.'];
  if (!Number.isInteger(body.function_level)) errs.function_level = ['A valid integer is required.'];
  const dl = body.detailed_location;
  if (!dl || !dl.city || !dl.country) errs.detailed_location = ['city and country are required.'];
  else if (!isLatLonString(dl.latitude) || !isLatLonString(dl.longitude)) {
    // quirk #4: lat/lon must be strings with ≤4 decimals.
    errs.detailed_location = ['latitude/longitude must be strings with at most 4 decimals.'];
  }
  if (Object.keys(errs).length) return [400, errs];
  const id = nextJobId++;
  const job = {
    id,
    title: body.title,
    company: COMPANY_ID,
    status: body.status ?? 1,
    function_name: body.function_name,
    function_level: body.function_level,
    detailed_location: dl,
    visibility: 'team',
    skills: [],
    languages: [],
    degrees: [],
  };
  jobs.set(id, job);
  return [201, publicJob(job)];
});

function publicJob(j) {
  return {
    id: j.id,
    title: j.title,
    company: j.company,
    status: j.status,
    function_name: j.function_name,
    function_level: j.function_level,
    detailed_location: j.detailed_location,
    visibility: j.visibility,
  };
}

// job.ts create: POST /job/{id}/skill/ {skill, proficiency_id, must_have, experience}
// (quirk #2: `skill`, not `skill_id`). Failures here propagate (all-or-nothing).
route('POST', /^\/job\/(\d+)\/skill\/$/, '/job/{id}/skill/', async ({ m, body }) => {
  const job = jobs.get(Number(m[1]));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  if (!body || !Number.isInteger(body.skill)) return [400, { skill: ['This field is required.'] }];
  if (!SKILL_BY_ID.has(body.skill)) return [400, { skill: [`Invalid pk "${body.skill}".`] }];
  const row = {
    id: nextRowId++,
    skill: body.skill,
    proficiency_id: body.proficiency_id,
    must_have: body.must_have === true,
    experience: body.experience,
  };
  job.skills.push(row);
  return [201, row];
});

// job.ts create: POST /job/{id}/language/ {language, read_level, write_level, speak_level} — best-effort.
route('POST', /^\/job\/(\d+)\/language\/$/, '/job/{id}/language/', async ({ m, body }) => {
  const job = jobs.get(Number(m[1]));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  if (!body || !Number.isInteger(body.language)) return [400, { language: ['This field is required.'] }];
  const row = { id: nextRowId++, ...body };
  job.languages.push(row);
  return [201, row];
});

// job.ts create: POST /job/{id}/education_degree/ {degree_id} (UNDERSCORE quirk) — best-effort.
route('POST', /^\/job\/(\d+)\/education_degree\/$/, '/job/{id}/education_degree/', async ({ m, body }) => {
  const job = jobs.get(Number(m[1]));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  if (!body || !Number.isInteger(body.degree_id)) return [400, { degree_id: ['This field is required.'] }];
  const row = { id: nextRowId++, ...body };
  job.degrees.push(row);
  return [201, row];
});

// job.ts create: PATCH /job/{id}/ {visibility:"ecosystem"} — best-effort.
route('PATCH', /^\/job\/(\d+)\/$/, '/job/{id}/', async ({ m, body }) => {
  const job = jobs.get(Number(m[1]));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  if (body && typeof body.visibility === 'string') job.visibility = body.visibility;
  return [200, publicJob(job)];
});

// job.ts get: GET /job/{id}/.
route('GET', /^\/job\/(\d+)\/$/, '/job/{id}/', async ({ m }) => {
  const job = jobs.get(Number(m[1]));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  return [200, publicJob(job)];
});

// --- Sync match (match.ts matchSync via match.start + hydrate.ts) ------------
// POST /match/talent/?job_id=&page_size=&page= body {sources:[slug]}.
//  - sources MUST contain the own slug: `[]`/unknown → 401 "Found invalid
//    sources or not enough privileges" (match.ts comment), which the app turns
//    into the local FALLBACK ranker.
//  - job must pass the completeness gate: ≥3 skills, ≥1 must_have (job.ts).
//  - rows carry the talent id on `id` (withTalentIds normalizes to talent_id),
//    plus score; extractMatchRows reads `results` + `count`.
//  - top_skills / location_label feed minimalRawFromResult (instant cards).
//  - >5 rows so matchWithRetry's "suspiciously low" retry doesn't fire.
route('POST', /^\/match\/talent\/$/, '/match/talent/', async ({ url, body }) => {
  const sources = body && Array.isArray(body.sources) ? body.sources : null;
  const allowed = new Set([OWN_SOURCE, FEED_SOURCE, ...EXTRA_SOURCES]);
  if (!sources || !sources.includes(OWN_SOURCE) || sources.some((s) => !allowed.has(s))) {
    return [401, { detail: 'Found invalid sources or not enough privileges' }];
  }
  const job = jobs.get(Number(url.searchParams.get('job_id')));
  if (!job) return [404, { detail: 'No Job matches the given query.' }];
  if (job.skills.length < 3 || !job.skills.some((s) => s.must_have)) {
    return [400, { detail: 'Job is not complete enough to match.' }];
  }
  const jobSkillIds = new Set(job.skills.map((s) => s.skill));
  const rows = TALENTS.filter((t) => t.skillIds.some((sid) => jobSkillIds.has(sid)))
    .sort((a, b) => b.score - a.score)
    .map((t) => ({
      id: t.id,
      first_name: t.first_name,
      last_name: t.last_name,
      score: t.score,
      location_label: `${t.place[0]}, Nederland`,
      top_skills: t.skillIds.slice(0, 3).map((sid) => SKILL_BY_ID.get(sid)?.name),
    }));
  // NB: never emit a `next` link — matchAllPages pages with `page=N` itself.
  const pageSize = Math.max(1, Number(url.searchParams.get('page_size')) || 25);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  return [
    200,
    { count: rows.length, next: null, previous: null, results: rows.slice((page - 1) * pageSize, page * pageSize) },
  ];
});

// --- Applicants (applications/ingest.ts → feedback.ts listApplicants) ---------
// GET /feedback/?job_id=&direction=1 (paginated). One of company_id/job_id/
// talent_id is required. Rows would carry talent_id|talent, added_at, applied —
// a freshly created mock job has no applicants, so the list is empty.
route('GET', /^\/feedback\/$/, '/feedback/', async ({ url }) => {
  const p = url.searchParams;
  if (!p.get('job_id') && !p.get('company_id') && !p.get('talent_id')) {
    return [400, { detail: 'One of company_id, job_id or talent_id is required.' }];
  }
  return [200, paginate([], url)];
});

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
let faults = [];
const centralFeedback = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const qs = url.search || '';
  const log = (status, extra = '') =>
    console.log(`[mock-8vance] ${req.method} ${url.pathname}${qs} -> ${status}${extra}`);

  if (url.pathname === '/__mock/stats') {
    send(res, 200, stats);
    return;
  }
  if (url.pathname === '/__mock/faults') {
    if (req.method === 'POST') {
      const parsed = await readBody(req);
      faults = Array.isArray(parsed) ? parsed : [];
      console.log(`[mock-8vance] faults set: ${JSON.stringify(faults)}`);
    }
    send(res, 200, faults);
    return;
  }
  // Stand-in for the CENTRAL findtalent web instance (ALS-226): a desktop with
  // FEEDBACK_CENTRAL_URL=<mock origin> forwards feedback here. Not 8vance.
  if (url.pathname === '/api/feedback/ingest' && req.method === 'POST') {
    const parsed = await readBody(req);
    if (req.headers['x-findtalent-source'] !== 'desktop' || !parsed || typeof parsed.message !== 'string') {
      log(400, ' (central ingest: bad request)');
      send(res, 400, { ok: false });
      return;
    }
    centralFeedback.push({ externalId: parsed.id ?? null, message: parsed.message, pageUrl: parsed.pageUrl ?? null });
    log(200, ` (central ingest #${centralFeedback.length})`);
    send(res, 200, { ok: true, id: `central-${centralFeedback.length}` });
    return;
  }
  if (url.pathname === '/__mock/feedback') {
    send(res, 200, centralFeedback);
    return;
  }
  if (url.pathname === '/__mock/health') {
    send(res, 200, { ok: true });
    return;
  }

  if (!url.pathname.startsWith(`${BASE}/`)) {
    console.log(`[mock-8vance] !!! UNHANDLED (outside ${BASE}) ${req.method} ${url.pathname}${qs}`);
    send(res, 404, { detail: 'Not found (outside mock base path).' });
    return;
  }
  const rel = url.pathname.slice(BASE.length);
  const body = req.method === 'GET' ? null : await readBody(req);

  // Fault injection for local repros (never in the smoke workflow):
  // POST /__mock/faults [{method, re, status|"hang"}] is handled above; here we
  // apply the first fault whose method + path regex match.
  const fault = faults.find((f) => (!f.method || f.method === req.method) && new RegExp(f.re).test(rel));
  if (fault) {
    if (fault.status === 'hang') {
      log('HANG (fault)');
      return; // never answer: the client times out
    }
    log(`${fault.status} (fault)`);
    send(res, fault.status, { detail: fault.detail || 'Injected fault.' });
    return;
  }

  const hit = routes.find((r) => r.method === req.method && r.re.test(rel));
  if (!hit) {
    console.log(`[mock-8vance] !!! UNHANDLED ${req.method} ${url.pathname}${qs} body=${JSON.stringify(body)}`);
    stats[`${req.method} UNHANDLED ${rel}`] = (stats[`${req.method} UNHANDLED ${rel}`] || 0) + 1;
    send(res, 404, { detail: 'Not found (route not implemented in mock-8vance).' });
    return;
  }

  // Bearer check for everything except the token endpoint (client.ts request()
  // sends `Authorization: Bearer <token>`; 401 → refresh + replay once).
  if (hit.label !== '/auth/token/client/') {
    const auth = req.headers.authorization || '';
    const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!tokens.has(tok)) {
      log(401, ' (bad/missing bearer)');
      send(res, 401, { detail: 'Authentication credentials were not provided.' });
      return;
    }
  }

  let status;
  let payload;
  try {
    [status, payload] = await hit.handler({ req, url, body, m: rel.match(hit.re) });
  } catch (err) {
    status = 500;
    payload = { detail: String(err && err.message ? err.message : err) };
  }
  const key = `${req.method} ${hit.label} ${status}`;
  stats[key] = (stats[key] || 0) + 1;
  const extra =
    req.method !== 'GET' && body
      ? ` body=${JSON.stringify(body).slice(0, 300)}`
      : '';
  log(status, status >= 400 ? `${extra} resp=${JSON.stringify(payload).slice(0, 200)}` : extra);
  send(res, status, payload);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-8vance] listening on http://127.0.0.1:${PORT}${BASE} (company ${COMPANY_ID}, own source ${OWN_SOURCE})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  });
}
