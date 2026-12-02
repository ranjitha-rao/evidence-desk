// Shared helpers for the seed scripts. Credentials come only from environment variables.
export const site = process.env.SITE ?? 'evidence-desk.atlassian.net';
const { ATLASSIAN_EMAIL: email, ATLASSIAN_API_TOKEN: token } = process.env;
if (!email || !token) {
  console.error('Set ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN with `export` first. Never paste the token anywhere.');
  process.exit(1);
}
// Returns a REST caller for one account. The seed uses a second account to approve a change.
export function caller(user, apiToken) {
  const auth = 'Basic ' + Buffer.from(`${user}:${apiToken}`).toString('base64');
  return async function call(path, init = {}) {
    const res = await fetch(`https://${site}${path}`, {
      ...init,
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
    });
    if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  };
}
export const call = caller(email, token);

export const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();

// /rest/api/3/field can leave out fields that have no context yet, so also page through
// /rest/api/3/field/search (admin), which lists every custom field.
export async function customFields(query = '') {
  const byId = new Map();
  for (const f of await call('/rest/api/3/field')) if (f.custom) byId.set(f.id, { id: f.id, name: f.name, type: f.schema?.type, custom: f.schema?.custom });
  let startAt = 0;
  for (;;) {
    const page = await call(`/rest/api/3/field/search?type=custom&maxResults=50&startAt=${startAt}&query=${encodeURIComponent(query)}`).catch((e) => {
      console.warn(`(field search unavailable: ${e.message.slice(0, 80)})`);
      return null;
    });
    if (!page) break;
    for (const f of page.values ?? []) byId.set(f.id, { id: f.id, name: f.name, type: f.schema?.type, custom: f.schema?.custom, description: f.description });
    if (page.isLast || !(page.values ?? []).length) break;
    startAt += page.values.length;
  }
  return [...byId.values()];
}

export const ORIGINAL_FIELDS = ['Original created', 'Original resolved', 'Original first response'];

// Finds exactly one Date Time Picker per name. Duplicates or date-only fields stop the script
// with a list, because IR-1 needs minutes and duplicates make it ambiguous which one holds data.
export async function originalFieldIds() {
  const all = await customFields('original');
  const ids = {};
  const problems = [];
  for (const name of ORIGINAL_FIELDS) {
    const matches = all.filter((f) => norm(f.name) === norm(name));
    const dt = matches.filter((f) => f.type === 'datetime');
    if (dt.length === 1) ids[name] = dt[0].id;
    else problems.push(`"${name}": ${matches.length ? matches.map((f) => `${f.id} (${f.type})`).join(', ') : 'not found'}${dt.length > 1 ? ' - more than one Date Time Picker' : dt.length === 0 ? ' - needs one Date Time Picker' : ''}`);
  }
  if (problems.length) {
    console.error('The "Original" fields need fixing:');
    for (const p of problems) console.error(`  ${p}`);
    console.error('Each name needs exactly one field of type Date Time Picker. See seed/README.md.');
    process.exit(1);
  }
  return ids;
}

// "2026-09-12 09:00" -> "2026-09-12T09:00:00.000+0000" (UTC)
export const jiraDateTime = (s) => (s ? `${s.replace(' ', 'T')}:00.000+0000` : null);

const isDone = (status) => status?.statusCategory?.key === 'done';
const BAD = /cancel|declin|reject|won.?t|duplicate|obsolete/i;
const GOOD = /resolv|done|complet|close|fix/i;
const goodDone = (status) => isDone(status) && !BAD.test(status?.name ?? '');

// Moves an issue to a proper done status (Resolved, Done, Completed or Closed, never Canceled or
// Declined) and makes sure Jira records a resolution. It walks up to 5 transitions, for example
// Open -> Work in progress -> Resolved, and reopens issues sitting in a cancel-like or
// unresolved done status first.
export async function resolveIssue(key, resolutionName = 'Done') {
  const get = () => call(`/rest/api/3/issue/${key}?fields=status,resolution`);
  const transitions = async () => (await call(`/rest/api/3/issue/${key}/transitions?expand=transitions.fields`)).transitions ?? [];
  const go = async (t) => {
    const body = { transition: { id: t.id } };
    if (isDone(t.to) && t.fields?.resolution) {
      const allowed = t.fields.resolution.allowedValues?.map((v) => v.name) ?? [];
      const name = allowed.find((n) => n === resolutionName) ?? allowed.find((n) => GOOD.test(n) && !BAD.test(n)) ?? resolutionName;
      body.fields = { resolution: { name } };
    }
    await call(`/rest/api/3/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify(body) });
  };

  let issue = await get();
  if (goodDone(issue.fields.status) && issue.fields.resolution) return { key, ok: true, how: `already in "${issue.fields.status.name}"` };

  // Leave a cancel-like or unresolved done status first.
  if (isDone(issue.fields.status)) {
    const out = (await transitions()).find((t) => !isDone(t.to) && !BAD.test(t.name));
    if (!out) return { key, ok: false, how: `stuck in "${issue.fields.status.name}" with no way to reopen` };
    await go(out);
    issue = await get();
  }

  const seen = new Set([issue.fields.status.name]);
  for (let step = 0; step < 5; step++) {
    const ts = await transitions();
    const into = ts.filter((t) => goodDone(t.to) && !BAD.test(t.name)).sort((a, b) => GOOD.test(b.to.name) - GOOD.test(a.to.name))[0];
    if (into) {
      await go(into);
      issue = await get();
      if (issue.fields.resolution) return { key, ok: true, how: `moved to "${issue.fields.status.name}"` };
      break;
    }
    // No proper done transition yet: step through a working status we haven't visited (prefer "progress").
    const next = ts
      .filter((t) => !isDone(t.to) && !BAD.test(t.name) && !seen.has(t.to.name))
      .sort((a, b) => /progress/i.test(b.to.name) - /progress/i.test(a.to.name))[0];
    if (!next) break;
    await go(next);
    seen.add(next.to.name);
    issue = await get();
  }
  try {
    await call(`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields: { resolution: { name: resolutionName } } }) });
    issue = await get();
  } catch {
    /* reported below */
  }
  return goodDone(issue.fields.status) && issue.fields.resolution
    ? { key, ok: true, how: `resolution set in "${issue.fields.status.name}"` }
    : { key, ok: false, how: `ended in "${issue.fields.status.name}" without a proper resolution; resolve it by hand` };
}
