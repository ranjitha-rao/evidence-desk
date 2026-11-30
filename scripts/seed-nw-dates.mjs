// Fills the "Original created" and "Original resolved" fields on the NW issues that were
// already imported, matched by summary. Use it instead of re-importing the CSV.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/seed-nw-dates.mjs
// Optional: PROJECT (default NW).
import { seedRows } from '../seed/data.mjs';
import { call, originalFieldIds, jiraDateTime, resolveIssue } from './lib/jira.mjs';

const project = process.env.PROJECT ?? 'NW';
const ids = await originalFieldIds();
const { web } = seedRows('a@example.com', 'b@example.com');

const { issues = [] } = await call('/rest/api/3/search/jql', {
  method: 'POST',
  body: JSON.stringify({ jql: `project = ${project} ORDER BY key ASC`, fields: ['summary', 'resolution'], maxResults: 100 }),
});

let failed = 0;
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
  let note = issue.fields.resolution ? 'resolved' : 'unresolved';
  if (resolved && !issue.fields.resolution) {
    const r = await resolveIssue(issue.key);
    note = r.ok ? `resolved: ${r.how}` : `NOT resolved: ${r.how}`;
    if (!r.ok) failed++;
  } else if (!resolved && issue.fields.resolution) {
    note += '  <-- should be open: reopen it by hand';
    failed++;
  }
  console.log(`update ${issue.key} "${summary}" (${note})`);
}
if (failed) {
  console.log(`\n${failed} issue(s) need attention. If the workflow sets no resolution, edit the NW workflow's transition into Done so it sets Resolution = Done, then run this script again.`);
  process.exitCode = 1;
}
