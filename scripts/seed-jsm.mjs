// Creates the 3 demo incidents in the JSM project HELP through the REST API, because Jira's
// CSV importer only targets software projects. Past dates go into the "Original ..." fields.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/seed-jsm.mjs
// Optional: SITE (default evidence-desk.atlassian.net), PROJECT (default HELP).
// Safe to re-run: an incident whose summary already exists in the project is skipped.
import { seedRows } from '../seed/data.mjs';
import { call, originalFieldIds, jiraDateTime } from './lib/jira.mjs';

const project = process.env.PROJECT ?? 'HELP';
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
});
const ids = await originalFieldIds();

const me = await call('/rest/api/3/myself');
const { help } = seedRows(me.emailAddress ?? 'a@example.com', 'b@example.com');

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
