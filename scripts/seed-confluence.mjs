// Creates the demo policy and postmortem pages in a Confluence space (default SECURITY), creating
// the space first if it doesn't exist. Safe to re-run: a page whose title exists is skipped.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/seed-confluence.mjs
// Optional: SITE, SPACE (default SECURITY), PROJECT (default HELP).
// The postmortem links the checkout incident by its real key, looked up by summary.
import { call } from './lib/jira.mjs';

const space = process.env.SPACE ?? 'SECURITY';
const project = process.env.PROJECT ?? 'HELP';

const found = await call('/rest/api/3/search/jql', {
  method: 'POST',
  body: JSON.stringify({ jql: `project = ${project} AND summary ~ "\\"Checkout returning 500 errors\\""`, fields: ['summary'], maxResults: 5 }),
}).catch(() => ({ issues: [] }));
const incident = found.issues?.find((i) => i.fields.summary === 'Checkout returning 500 errors')?.key;
if (!incident) {
  console.error(`Incident "Checkout returning 500 errors" not found in ${project}. Run scripts/seed-jsm.mjs first.`);
  process.exit(1);
}
console.log(`Postmortem will link ${incident}.`);

// The space: look it up by key, and create it if it's missing (v2 first, then v1).
async function ensureSpace() {
  const got = await call(`/wiki/api/v2/spaces?keys=${encodeURIComponent(space)}&limit=1`);
  if (got.results?.length) return got.results[0].id;
  const body = JSON.stringify({ key: space, name: space === 'SECURITY' ? 'Security' : space });
  const made =
    (await call('/wiki/api/v2/spaces', { method: 'POST', body }).catch(() => null)) ??
    (await call('/wiki/rest/api/space', { method: 'POST', body }));
  console.log(`create space ${space}`);
  return String(made.id);
}
const spaceId = await ensureSpace();

const PAGES = [
  { title: 'Information Security Policy', label: 'policy', body: '<p>Owner: Security</p><p>Last reviewed: 2026-03-01</p><p>This policy sets how Northwind Ledger protects customer data.</p>' },
  { title: 'Acceptable Use Policy', label: 'policy', body: '<p>Owner: IT</p><p>Last reviewed: 2025-06-01</p><p>Rules for using company devices and accounts.</p>' },
  { title: 'Incident Response Policy', label: 'policy', body: '<p>Owner: Security</p><p>Last reviewed: 2026-07-15</p><p>P1 incidents are acknowledged within 30 minutes and get a postmortem.</p>' },
  { title: 'Postmortem: Checkout returning 500 errors', label: 'postmortem', body: `<p>Incident: ${incident}</p><p>Root cause: a bad deploy of 2.4. Rolled back after 2 hours.</p><p>Actions: add a canary stage.</p>` },
];

for (const p of PAGES) {
  const existing = await call(`/wiki/api/v2/pages?space-id=${spaceId}&title=${encodeURIComponent(p.title)}&limit=1`);
  let id = existing.results?.[0]?.id;
  if (id) {
    console.log(`skip   ${p.title} (exists, id ${id})`);
  } else {
    const page = await call('/wiki/api/v2/pages', {
      method: 'POST',
      body: JSON.stringify({ spaceId, status: 'current', title: p.title, body: { representation: 'storage', value: p.body } }),
    });
    id = page.id;
    console.log(`create ${p.title} (id ${id})`);
  }
  // Labels are only writable through v1. Adding an existing label is harmless.
  await call(`/wiki/rest/api/content/${id}/label`, { method: 'POST', body: JSON.stringify([{ prefix: 'global', name: p.label }]) }).catch((e) => {
    console.log(`       could not add label "${p.label}" to "${p.title}" (${e.message.slice(0, 120)}). Add it by hand.`);
    process.exitCode = 1;
  });
}
console.log(`Done. Use space key ${space} in Evidence Desk.`);
