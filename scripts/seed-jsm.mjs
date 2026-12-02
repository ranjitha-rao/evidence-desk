// Creates the 3 demo incidents in the JSM project HELP through the REST API, because Jira's
// CSV importer only targets software projects. Past dates go into the "Original ..." fields.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/seed-jsm.mjs
// Optional: SITE (default evidence-desk.atlassian.net), PROJECT (default HELP).
// Safe to re-run: an incident whose summary already exists in the project is skipped.
import { seedRows } from '../seed/data.mjs';
import { call, originalFieldIds, jiraDateTime, resolveIssue } from './lib/jira.mjs';

const project = process.env.PROJECT ?? 'HELP';
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
});
const ids = await originalFieldIds();

// Check the project and its work types before creating anything.
const proj = await call(`/rest/api/3/project/${project}`).catch(() => null);
if (!proj) {
  console.error(`Project ${project} was not found, or you can't see it. Create "Northwind Help" (key ${project}) from the Jira Service Management "IT service management" template.`);
  process.exit(1);
}
const meta = await call(`/rest/api/3/issue/createmeta/${project}/issuetypes?maxResults=100`);
const types = meta.issueTypes ?? meta.values ?? [];
console.log(`Project ${proj.key} "${proj.name}" (${proj.projectTypeKey}${proj.style ? `, ${proj.style}` : ''}). Work types: ${types.map((t) => t.name).join(', ') || 'none'}`);
const plain = (n) => n.replace(/^\s*\[system\]\s*/i, '').trim().toLowerCase();
const typeId = (name) => types.find((t) => plain(t.name) === plain(name))?.id;
if (!typeId('Change')) console.warn(`Note: ${project} has no Change work type, so the change-approval check (CM-2) will have no evidence. See seed/README.md.`);
if (!typeId('Incident')) {
  console.error(
    proj.projectTypeKey !== 'service_desk'
      ? `${project} is a ${proj.projectTypeKey} project, not a service project. Create a new JSM project from the "IT service management" template (the checks need its Incident and Change types).`
      : `${project} has no "Incident" work type. Either create the project from the "IT service management" template, or add an "Incident" work type in Project settings → Work types.`,
  );
  process.exit(1);
}

const me = await call('/rest/api/3/myself');
const { help } = seedRows(me.emailAddress ?? 'a@example.com', 'b@example.com');

for (const [summary, type, priority, , , created, resolved, , description, firstResponse] of help) {
  const jql = `project = ${project} AND summary ~ "\\"${summary.replace(/"/g, '')}\\""`;
  const existing = await call('/rest/api/3/search/jql', { method: 'POST', body: JSON.stringify({ jql, fields: ['summary'], maxResults: 5 }) });
  const found = existing.issues?.find((i) => i.fields.summary === summary);
  if (found) {
    // Already created: just make sure it sits in a proper resolved status (fixes "Canceled").
    const r = resolved ? await resolveIssue(found.key) : { ok: true, how: 'left open' };
    console.log(`exists ${found.key} ${summary} (${r.ok ? r.how : `NOT resolved: ${r.how}`})`);
    continue;
  }

  const issue = await call('/rest/api/3/issue', {
    method: 'POST',
    body: JSON.stringify({
      fields: {
        project: { key: project },
        issuetype: { id: typeId(type) },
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
  const r = await resolveIssue(issue.key);
  console.log(`create ${issue.key} ${summary} (${r.ok ? `resolved: ${r.how}` : `NOT resolved: ${r.how}`})`);
}
console.log('Each incident should now be in Resolved (or Done/Completed), never Canceled.');
