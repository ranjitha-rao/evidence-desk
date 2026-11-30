// Writes the Jira CSV import files for the "Northwind Ledger" demo site.
// Emails come from environment variables so no personal address is committed:
//   DEV_A_EMAIL=you@example.com DEV_B_EMAIL=you+dev@example.com node scripts/make-seed-csv.mjs
// Audit period for the demo: 2026-09-01 to 2026-11-30.
import { writeFileSync, mkdirSync } from 'node:fs';
import { seedRows } from '../seed/data.mjs';

const A = process.env.DEV_A_EMAIL;
const B = process.env.DEV_B_EMAIL;
if (!A || !B || A === B) {
  console.error('Set DEV_A_EMAIL and DEV_B_EMAIL to two different users on the site.');
  process.exit(1);
}

const rows = seedRows(A, B);
// Add a Resolution column so imported issues count as resolved in Jira (resolutiondate is set).
const withResolution = (r, resolvedIdx) => [...r, r[resolvedIdx] ? 'Done' : ''];
const web = rows.web.map((r) => withResolution(r, 7));
const help = rows.help.map((r) => withResolution(r, 6));

const csv = (rows) =>
  rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';

mkdirSync('seed/out', { recursive: true });
writeFileSync(
  'seed/out/northwind-web.csv',
  csv([['Summary', 'Issue Type', 'Priority', 'Labels', 'Assignee', 'Code reviewer', 'Original created', 'Original resolved', 'Status', 'Description', 'Resolution'], ...web]),
);
writeFileSync(
  'seed/out/northwind-help.csv',
  csv([['Summary', 'Issue Type', 'Priority', 'Reporter', 'Assignee', 'Original created', 'Original resolved', 'Status', 'Description', 'Original first response', 'Resolution'], ...help]),
);
console.log('Wrote seed/out/northwind-web.csv (9 issues) and seed/out/northwind-help.csv (3 incidents).');
