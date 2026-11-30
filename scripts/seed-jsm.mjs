// Creates the 3 demo incidents in the JSM project HELP through the REST API, because Jira's
// CSV importer only targets software projects. Past dates go into the "Original ..." fields.
//   ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=... node scripts/seed-jsm.mjs
// Optional: SITE (default evidence-desk.atlassian.net), PROJECT (default HELP).
// Safe to re-run: an incident whose summary already exists in the project is skipped.
import { seedRows } from '../seed/data.mjs';

const site = process.env.SITE ?? 'evidence-desk.atlassian.net';
const project = process.env.PROJECT ?? 'HELP';
const { ATLASSIAN_EMAIL: email, ATLASSIAN_API_TOKEN: token } = process.env;
if (!email || !token) {
  console.error('Set ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN (never commit them).');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

async function call(path, init = {}) {
  const res = await fetch(`https://${site}${path}`, {
    ...init,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  return res.status === 204 ? null : res.json();
}

// "2026-09-12 09:00" -> "2026-09-12T09:00:00.000+0000" (Jira date-time field format, UTC)
const jiraDateTime = (s) => (s ? `${s.replace(' ', 'T')}:00.000+0000` : null);
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
});

const fields = await call('/rest/api/3/field');
// Forgiving match: case, extra spaces, underscores and hyphens are ignored.
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
const fieldId = (name) => fields.find((f) => norm(f.name) === norm(name))?.id;
const ids = {
  'Original created': fieldId('Original created'),
  'Original resolved': fieldId('Original resolved'),
  'Original first response': fieldId('Original first response'),
};
const missing = Object.entries(ids).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.error(`Missing custom fields: ${missing.join(', ')}`);
  console.error('Custom fields with "original" or a date type on this site:');
  for (const f of fields.filter((f) => f.custom && (/original/i.test(f.name) || /date/i.test(f.schema?.type ?? '')))) {
    console.error(`  ${f.id}  "${f.name}"  type=${f.schema?.type}  ${f.schema?.custom ?? ''}`);
  }
  console.error('Rename a field to the exact name above, or create it as a Date Time Picker.');
  process.exit(1);
}
const wrongType = Object.entries(ids).filter(([, id]) => fields.find((f) => f.id === id)?.schema?.type !== 'datetime');
for (const [k] of wrongType) console.warn(`Warning: "${k}" is not a Date Time Picker field; the time of day may be lost.`);

const me = await call('/rest/api/3/myself');
const { help } = seedRows(me.emailAddress ?? email, 'unused@example.com');

for (const [summary, type, priority, , , created, resolved, , description, firstResponse] of help) {
  const jql = `project = ${project} AND summary ~ "\\"${summary.replace(/"/g, '')}\\""`;
  const existing = await call('/rest/api/3/search/jql', { method: 'POST', body: JSON.stringify({ jql, fields: ['summary'], maxResults: 5 }) });
  if (existing.issues?.some((i) => i.fields.summary === summary)) {
    console.log(`skip   ${summary} (exists)`);
    continue;
  }

  const issue = await call('/rest/api/3/issue', {
    method: 'POST',
    body: JSON.stringify({
      fields: {
        project: { key: project },
        issuetype: { name: type },
        summary,
        priority: { name: priority },
        description: adf(description),
        [ids['Original created']]: jiraDateTime(created),
        [ids['Original resolved']]: jiraDateTime(resolved),
        [ids['Original first response']]: jiraDateTime(firstResponse),
      },
    }),
  });

  // Move it to a done status so Jira records a resolution.
  const { transitions } = await call(`/rest/api/3/issue/${issue.key}/transitions`);
  const done = transitions.find((t) => t.to?.statusCategory?.key === 'done');
  if (done) {
    await call(`/rest/api/3/issue/${issue.key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: done.id } }) });
    console.log(`create ${issue.key} ${summary} (moved to "${done.to.name}")`);
  } else {
    console.log(`create ${issue.key} ${summary} (no direct transition to done: resolve it by hand)`);
  }
}
console.log('Check each incident shows a Resolution. If not, resolve it by hand in Jira.');
