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
const fieldId = (name) => fields.find((f) => f.name.toLowerCase() === name.toLowerCase())?.id;
const ids = {
  created: fieldId('Original created'),
  resolved: fieldId('Original resolved'),
  firstResponse: fieldId('Original first response'),
};
for (const [k, v] of Object.entries(ids)) if (!v) throw new Error(`Custom field for "${k}" not found. Create the three "Original ..." Date Time Picker fields first.`);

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
        [ids.created]: jiraDateTime(created),
        [ids.resolved]: jiraDateTime(resolved),
        [ids.firstResponse]: jiraDateTime(firstResponse),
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
