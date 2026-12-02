// Shows what Evidence Desk sees for one change request: its work type, request type,
// resolution and JSM approvals. Read-only.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/check-approval.mjs HELP-8
import { call, customFields } from './lib/jira.mjs';

const key = process.argv[2];
if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key ?? '')) {
  console.error('Usage: node scripts/check-approval.mjs HELP-8');
  process.exit(1);
}
const show = async (label, fn) => {
  try {
    console.log(`${label}:`, JSON.stringify(await fn(), null, 1));
  } catch (e) {
    console.log(`${label}: ${e.message.slice(0, 200)}`);
  }
};

await show('Issue', async () => {
  const i = await call(`/rest/api/3/issue/${key}?fields=issuetype,status,labels,resolution,resolutiondate`);
  return { type: i.fields.issuetype?.name, status: i.fields.status?.name, labels: i.fields.labels, resolution: i.fields.resolution?.name ?? null, resolved: i.fields.resolutiondate };
});
await show('Request type', async () => {
  const r = await call(`/rest/servicedeskapi/request/${key}?expand=requestType`);
  return r.requestType?.name ?? null;
});
await show('Approvals', async () => {
  const a = await call(`/rest/servicedeskapi/request/${key}/approval`);
  return (a.values ?? []).map((v) => ({ name: v.name, finalDecision: v.finalDecision, completed: v.completedDate?.iso8601 ?? null, approvers: (v.approvers ?? []).map((x) => x.approverDecision) }));
});
await show('Approvals field', async () => {
  const f = (await customFields()).find((x) => /sd-approvals$/.test(x.custom ?? ''));
  if (!f) return 'no Approvals field on this site';
  // Same request the app makes: a JQL search that asks for the field.
  const res = await call('/rest/api/3/search/jql', { method: 'POST', body: JSON.stringify({ jql: `key = ${key}`, fields: [f.id, 'summary'], maxResults: 1 }) });
  const i = res?.issues?.[0];
  if (!i) return { field: f.id, problem: 'search returned no issue', responseKeys: Object.keys(res ?? {}) };
  if (!i.fields) return { field: f.id, problem: 'issue has no fields', issueKeys: Object.keys(i) };
  const v = i.fields[f.id];
  return { field: f.id, fieldName: f.name, returnedFields: Object.keys(i.fields), value: Array.isArray(v) ? v.map((a) => ({ name: a.name, finalDecision: a.finalDecision, completed: a.completedDate?.iso8601 ?? null })) : v ?? null };
});
