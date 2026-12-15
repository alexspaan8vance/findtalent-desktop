'use strict';
// Writes desktop/build-info.json (gitignored) with build-time settings the
// packaged app reads at runtime. Kept out of git so the public repo carries no
// deploy hostnames; release.yml supplies them from repository variables.
const fs = require('node:fs');
const path = require('node:path');

const url = (process.env.FT_FEEDBACK_CENTRAL_URL || '').trim().replace(/\/+$/, '');
if (url && !/^https:\/\//.test(url)) {
  console.error('[build-info] FT_FEEDBACK_CENTRAL_URL must start with https://');
  process.exit(1);
}
const out = path.join(__dirname, '..', 'desktop', 'build-info.json');
fs.writeFileSync(out, JSON.stringify({ feedbackCentralUrl: url }, null, 2) + '\n');
console.log(`[build-info] feedback central URL ${url ? 'set' : 'not set (feedback stays local)'}`);
