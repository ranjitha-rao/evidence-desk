// Fills the "Original created" and "Original resolved" fields on the NW issues that were
// already imported, matched by summary. Use it instead of re-importing the CSV.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/seed-nw-dates.mjs
// Optional: PROJECT (default NW).
import { seedRows } from '../seed/data.mjs';
import { call, originalFieldIds, jiraDateTime } from './lib/jira.mjs';

const project = process.env.PROJECT ?? 'NW';
const ids = await originalFieldIds();
const { web } = seedRows('a@example.com', 'b@example.com');

const { issues = [] } = await call('/rest/api/3/search/jql', {
  method: 'POST',
  body: JSON.stringify({ jql: `project = ${project} ORDER BY key ASC`, fields: ['summary', 'resolution'], maxResults: 100 }),
});

for (const [summary, , , , , , created, resolved] of web) {
  const hits = issues.filter((i) => i.fields.summary === summary);
  if (hits.length !== 1) {
    console.log(`skip   "${summary}" (${hits.length} issues with this summary)`);
    continue;
  }
  const issue = hits[0];
  await call(`/rest/api/3/issue/${issue.key}`, {
    method: 'PUT',
    body: JSON.stringify({ fields: { [ids['Original created']]: jiraDateTime(created), [ids['Original resolved']]: jiraDateTime(resolved) } }),
  });
  const res = issue.fields.resolution ? 'resolved' : 'unresolved';
  const warn = Boolean(resolved) !== Boolean(issue.fields.resolution) ? '  <-- resolution does not match the seed, fix by hand' : '';
  console.log(`update ${issue.key} "${summary}" (${res})${warn}`);
}
