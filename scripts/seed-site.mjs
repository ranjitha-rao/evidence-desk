// Seeds a fresh Atlassian site (for example a Forge demo site) with the whole Northwind Ledger demo
// in one go: custom fields, projects NW and HELP, their screens, 9 NW issues, 3 incidents, 2 change
// requests (one approved by a second account), and the Confluence space with 4 pages.
// Safe to re-run: anything that already exists is kept.
//
//   export SITE=your-site.atlassian.net
//   export ATLASSIAN_EMAIL=you@example.com ATLASSIAN_API_TOKEN=...      # site admin
//   export APPROVER_EMAIL=you+2@example.com APPROVER_API_TOKEN=...      # a second user on the site
//   node scripts/seed-site.mjs
//
// The second user is the code reviewer on most NW issues and approves the "DB failover test" change.
// Never paste tokens into chat or commit them.
import { spawnSync } from 'node:child_process';
import { seedRows } from '../seed/data.mjs';
import { call, caller, customFields, norm, jiraDateTime, resolveIssue, site, ORIGINAL_FIELDS } from './lib/jira.mjs';

const { APPROVER_EMAIL, APPROVER_API_TOKEN } = process.env;
if (!APPROVER_EMAIL || !APPROVER_API_TOKEN) {
  console.error('Set APPROVER_EMAIL and APPROVER_API_TOKEN for a second user on the site (with `export`).');
  process.exit(1);
}
const callB = caller(APPROVER_EMAIL, APPROVER_API_TOKEN);
const NW = process.env.NW_KEY ?? 'NW';
const HELP = process.env.PROJECT ?? 'HELP';
const SPACE = process.env.SPACE ?? 'SECURITY';
const step = (s) => console.log(`\n== ${s}`);
const problems = [];

const me = await call('/rest/api/3/myself');
const other = await callB('/rest/api/3/myself');
if (me.accountId === other.accountId) {
  console.error('APPROVER_EMAIL must be a different user from ATLASSIAN_EMAIL.');
  process.exit(1);
}
console.log(`Site ${site}. Main user ${me.displayName}, second user ${other.displayName}.`);

// ---------------------------------------------------------------- fields
step('Custom fields');
const FIELD_SPECS = [
  ...ORIGINAL_FIELDS.map((name) => ({ name, type: 'com.atlassian.jira.plugin.system.customfieldtypes:datetime', searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:datetimerange', schemaType: 'datetime' })),
  { name: 'Code reviewer', type: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker', searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:userpickergroupsearcher', schemaType: 'user' },
];
const fieldIds = {};
{
  const all = await customFields();
  for (const spec of FIELD_SPECS) {
    const hit = all.find((f) => norm(f.name) === norm(spec.name) && f.type === spec.schemaType);
    if (hit) {
      fieldIds[spec.name] = hit.id;
      console.log(`keep   ${spec.name} (${hit.id})`);
    } else {
      const made = await call('/rest/api/3/field', { method: 'POST', body: JSON.stringify({ name: spec.name, type: spec.type, searcherKey: spec.searcherKey }) });
      fieldIds[spec.name] = made.id;
      console.log(`create ${spec.name} (${made.id})`);
    }
  }
}

// ---------------------------------------------------------------- projects
step('Projects');
async function ensureProject(key, name, projectTypeKey, templates) {
  const existing = await call(`/rest/api/3/project/${key}`).catch(() => null);
  if (existing) {
    console.log(`keep   ${key} "${existing.name}" (${existing.projectTypeKey})`);
    return existing;
  }
  for (const projectTemplateKey of templates) {
    try {
      await call('/rest/api/3/project', {
        method: 'POST',
        body: JSON.stringify({ key, name, projectTypeKey, projectTemplateKey, leadAccountId: me.accountId, assigneeType: 'UNASSIGNED' }),
      });
      console.log(`create ${key} "${name}" from ${projectTemplateKey}`);
      return await call(`/rest/api/3/project/${key}`);
    } catch (e) {
      console.log(`       template ${projectTemplateKey} not available (${e.message.slice(0, 120)})`);
    }
  }
  throw new Error(`Could not create project ${key}. Create it by hand (see seed/README.md) and run this again.`);
}
await ensureProject(NW, 'Northwind Web', 'software', ['com.pyxis.greenhopper.jira:gh-simplified-kanban-classic', 'com.pyxis.greenhopper.jira:gh-simplified-basic']);
await ensureProject(HELP, 'Northwind Help', 'service_desk', [
  'com.atlassian.servicedesk:simplified-it-service-management',
  'com.atlassian.servicedesk:simplified-it-service-management-basic',
  'com.atlassian.servicedesk:itil-v2-service-desk-project',
]);

// ---------------------------------------------------------------- screens
// Company-managed projects get screens named "<KEY>: ...". Put our fields on the first tab of each,
// or the API refuses to set them ("not on the appropriate screen").
step('Screens');
{
  const screens = [];
  for (let startAt = 0; ; ) {
    const page = await call(`/rest/api/3/screens?maxResults=100&startAt=${startAt}`);
    screens.push(...(page.values ?? []));
    if (page.isLast || !(page.values ?? []).length) break;
    startAt += page.values.length;
  }
  const ours = screens.filter((s) => s.name.startsWith(`${NW}:`) || s.name.startsWith(`${HELP}:`));
  if (!ours.length) problems.push(`No screens named "${NW}: ..." or "${HELP}: ..." were found. Add the 4 fields to the projects' screens by hand.`);
  for (const s of ours) {
    const tabs = await call(`/rest/api/3/screens/${s.id}/tabs`);
    if (!tabs.length) continue;
    const onScreen = new Set();
    for (const t of tabs) for (const f of await call(`/rest/api/3/screens/${s.id}/tabs/${t.id}/fields`)) onScreen.add(f.id);
    const missing = Object.values(fieldIds).filter((id) => !onScreen.has(id));
    for (const fieldId of missing) await call(`/rest/api/3/screens/${s.id}/tabs/${tabs[0].id}/fields`, { method: 'POST', body: JSON.stringify({ fieldId }) });
    console.log(`${missing.length ? 'update' : 'keep  '} ${s.name}${missing.length ? ` (+${missing.length} fields)` : ''}`);
  }
}

// ---------------------------------------------------------------- NW issues
step(`${NW} issues`);
const adf = (text) => ({ type: 'doc', version: 1, content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) });
async function workTypes(project) {
  const meta = await call(`/rest/api/3/issue/createmeta/${project}/issuetypes?maxResults=100`);
  return meta.issueTypes ?? meta.values ?? [];
}
const plain = (n) => n.replace(/^\s*\[system\]\s*/i, '').trim().toLowerCase();
async function findBySummary(project, summary) {
  const res = await call('/rest/api/3/search/jql', {
    method: 'POST',
    body: JSON.stringify({ jql: `project = ${project} AND summary ~ "\\"${summary.replace(/"/g, '')}\\""`, fields: ['summary'], maxResults: 10 }),
  });
  return res.issues?.find((i) => i.fields.summary === summary)?.key ?? null;
}
{
  const types = await workTypes(NW);
  const typeId = (name) => (types.find((t) => plain(t.name) === plain(name)) ?? types.find((t) => plain(t.name) === 'task'))?.id;
  const accountOf = { A: me.accountId, B: other.accountId };
  const { web } = seedRows('A', 'B');
  for (const [summary, type, priority, labels, assignee, reviewer, created, resolved, , description] of web) {
    const existing = await findBySummary(NW, summary);
    if (existing) {
      console.log(`keep   ${existing} ${summary}`);
      continue;
    }
    const fields = {
      project: { key: NW },
      issuetype: { id: typeId(type) },
      summary,
      priority: { name: priority },
      description: adf(description),
      labels: labels ? labels.split(' ') : [],
      assignee: { accountId: accountOf[assignee] },
      [fieldIds['Original created']]: jiraDateTime(created),
      [fieldIds['Original resolved']]: jiraDateTime(resolved),
    };
    if (reviewer) fields[fieldIds['Code reviewer']] = { accountId: accountOf[reviewer] };
    const issue = await call('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
    let note = 'open';
    if (resolved) {
      const r = await resolveIssue(issue.key);
      note = r.ok ? `resolved: ${r.how}` : `NOT resolved: ${r.how}`;
      if (!r.ok) problems.push(`${issue.key} ${summary}: ${r.how}`);
    }
    console.log(`create ${issue.key} ${summary} (${note})`);
  }
}

// ---------------------------------------------------------------- incidents (existing script)
step(`${HELP} incidents`);
const env = { ...process.env, PROJECT: HELP, SPACE };
const run = (script) => {
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit', env });
  if (r.status !== 0) throw new Error(`${script} failed. Fix the message above and run this again.`);
};
run('scripts/seed-jsm.mjs');

// ---------------------------------------------------------------- change requests
step(`${HELP} change requests`);
async function addLabel(key, label) {
  await call(`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ update: { labels: [{ add: label }] } }) });
}
{
  const types = await workTypes(HELP);
  // 1. Emergency config change: a plain work item with no approval step (the CM-2 exception).
  const summary1 = 'Emergency config change';
  let key1 = await findBySummary(HELP, summary1);
  if (!key1) {
    const t = types.find((x) => plain(x.name) === 'task') ?? types.find((x) => /change/i.test(x.name)) ?? types.find((x) => !/incident|sub/i.test(x.name));
    const issue = await call('/rest/api/3/issue', {
      method: 'POST',
      body: JSON.stringify({ fields: { project: { key: HELP }, issuetype: { id: t.id }, summary: summary1, labels: ['change'], description: adf('Raised the connection pool limit on the payments database during an incident.') } }),
    });
    key1 = issue.key;
    const r = await resolveIssue(key1);
    console.log(`create ${key1} ${summary1} as ${t.name} (${r.ok ? r.how : `NOT resolved: ${r.how}`})`);
  } else console.log(`keep   ${key1} ${summary1}`);

  // 2. DB failover test: a portal request with an approval step, approved by the second user, then resolved.
  const summary2 = 'DB failover test';
  let key2 = await findBySummary(HELP, summary2);
  if (key2) {
    console.log(`keep   ${key2} ${summary2}`);
  } else {
    const desks = await call('/rest/servicedeskapi/servicedesk?limit=100');
    const desk = desks.values?.find((d) => d.projectKey === HELP);
    if (!desk) throw new Error(`${HELP} is not a service project.`);
    const approvalType = types.find((x) => /approval/i.test(x.name)) ?? types.find((x) => plain(x.name) === 'change');
    if (!approvalType) throw new Error(`${HELP} has no "Service request with approvals" or "Change" work type.`);
    const rts = await call(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype?limit=100`);
    let rt = rts.values?.find((x) => x.issueTypeId === approvalType.id);
    if (!rt) {
      rt = await call(`/rest/servicedeskapi/servicedesk/${desk.id}/requesttype`, {
        method: 'POST',
        headers: { 'X-ExperimentalApi': 'opt-in' },
        body: JSON.stringify({ issueTypeId: approvalType.id, name: 'Request a production change', description: 'Ask for approval before changing production.' }),
      });
      console.log(`create request type "${rt.name}" (${approvalType.name})`);
    }
    const req = await call('/rest/servicedeskapi/request', {
      method: 'POST',
      body: JSON.stringify({ serviceDeskId: desk.id, requestTypeId: rt.id, requestFieldValues: { summary: summary2, description: 'Planned failover of the primary database to the replica.' } }),
    });
    key2 = req.issueKey;
    await addLabel(key2, 'change');
    const approvers = (await customFields()).find((f) => /sd-approvers$/.test(f.custom ?? ''));
    if (approvers) {
      await call(`/rest/api/3/issue/${key2}`, { method: 'PUT', body: JSON.stringify({ fields: { [approvers.id]: [{ accountId: other.accountId }] } }) }).catch((e) =>
        problems.push(`${key2}: could not set Approvers (${e.message.slice(0, 120)}). Set it to the second user by hand.`),
      );
    }
    // Move it into the approval status if it isn't there yet.
    const pendingApproval = async () => (await call(`/rest/servicedeskapi/request/${key2}/approval`)).values?.find((a) => a.finalDecision === 'pending');
    let pending = await pendingApproval();
    if (!pending) {
      const { transitions = [] } = await call(`/rest/api/3/issue/${key2}/transitions`);
      const toApproval = transitions.find((t) => /approv/i.test(t.to?.name ?? ''));
      if (toApproval) await call(`/rest/api/3/issue/${key2}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: toApproval.id } }) });
      pending = await pendingApproval();
    }
    if (!pending) {
      problems.push(`${key2}: no pending approval. Set Approvers to the second user, move it to "Waiting for approval", approve it as that user, then resolve it.`);
    } else {
      await callB(`/rest/servicedeskapi/request/${key2}/approval/${pending.id}`, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) });
      await new Promise((r) => setTimeout(r, 3000)); // let the approval land before resolving
      const r = await resolveIssue(key2);
      console.log(`create ${key2} ${summary2} (approved by ${other.displayName}; ${r.ok ? r.how : `NOT resolved: ${r.how}`})`);
    }
  }
}

// ---------------------------------------------------------------- Confluence (existing script)
step(`Confluence space ${SPACE}`);
run('scripts/seed-confluence.mjs');

if (problems.length) {
  console.log('\nNeeds attention:');
  for (const p of problems) console.log(`  - ${p}`);
  process.exitCode = 1;
} else {
  console.log(`\nDone. In Evidence Desk use projects ${NW}, service desk ${HELP}, space ${SPACE}, period 2026-09-01 to 2026-12-31.`);
}
