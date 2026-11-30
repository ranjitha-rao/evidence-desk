// Shared helpers for the seed scripts. Credentials come only from environment variables.
export const site = process.env.SITE ?? 'evidence-desk.atlassian.net';
const { ATLASSIAN_EMAIL: email, ATLASSIAN_API_TOKEN: token } = process.env;
if (!email || !token) {
  console.error('Set ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN with `export` first. Never paste the token anywhere.');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

export async function call(path, init = {}) {
  const res = await fetch(`https://${site}${path}`, {
    ...init,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  return res.status === 204 ? null : res.json();
}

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

// Moves an issue to a done status and makes sure Jira records a resolution. Handles issues
// that were imported straight into Done without one: they are moved out of Done and back,
// and the resolution is passed on the transition when its screen offers it.
export async function resolveIssue(key, resolutionName = 'Done') {
  const get = () => call(`/rest/api/3/issue/${key}?fields=status,resolution`);
  const transitions = async () => (await call(`/rest/api/3/issue/${key}/transitions?expand=transitions.fields`)).transitions ?? [];
  const go = (t, withResolution) =>
    call(`/rest/api/3/issue/${key}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ transition: { id: t.id }, ...(withResolution ? { fields: { resolution: { name: resolutionName } } } : {}) }),
    });

  let issue = await get();
  if (issue.fields.resolution) return { key, ok: true, how: 'already resolved' };

  if (isDone(issue.fields.status)) {
    const out = (await transitions()).find((t) => !isDone(t.to));
    if (!out) return { key, ok: false, how: 'stuck in a done status with no way out' };
    await go(out, false);
  }
  const into = (await transitions()).find((t) => isDone(t.to));
  if (!into) return { key, ok: false, how: 'no transition to a done status' };
  await go(into, Boolean(into.fields?.resolution));

  issue = await get();
  if (issue.fields.resolution) return { key, ok: true, how: `moved to "${into.to.name}"` };
  // Last try: set it directly (works only if Resolution is on the edit screen).
  try {
    await call(`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields: { resolution: { name: resolutionName } } }) });
    issue = await get();
  } catch {
    /* reported below */
  }
  return issue.fields.resolution
    ? { key, ok: true, how: 'resolution set on edit' }
    : { key, ok: false, how: `in "${issue.fields.status.name}" but the workflow sets no resolution` };
}
