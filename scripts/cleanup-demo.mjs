// Puts the demo site back to the seeded state before a recording or a judge's test.
// Dry run by default: it lists what it would change. Add --apply to make the changes.
//
//   export SITE=one-atlas-kmmk.atlassian.net ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...
//   node scripts/cleanup-demo.mjs            # show what would change
//   node scripts/cleanup-demo.mjs --apply    # change it
//
// What it does:
// - Restores the 4 seeded Confluence pages (policies and the HELP postmortem) to their seed text.
// - Moves other pages in the space that are labeled policy or postmortem, or have "policy" in the
//   title, to the trash (for example "Agent usage policy"). Drafts, the space home page and
//   evidence packs are left alone. Trashed pages can be restored from the space's trash.
// - Deletes every comment on the seeded NW and HELP issues. The seed creates no comments, so any
//   comment there was added by hand.
// - Restores the description of any seeded issue whose text no longer matches the seed. The
//   planted lines the demo needs (NW-2's auditor note, the login outage's "do not include") are
//   part of the seed and stay.
import { call } from './lib/jira.mjs';
import { seedRows } from '../seed/data.mjs';
import { seedPages, CHANGE_DESCRIPTIONS } from '../seed/pages.mjs';
import { adfToText } from '../src/data/normalize.js';

const APPLY = process.argv.includes('--apply');
const NW = process.env.NW_KEY ?? 'NW';
const HELP = process.env.PROJECT ?? 'HELP';
const SPACE = process.env.SPACE ?? 'SECURITY';
const say = (verb, what) => console.log(`${APPLY ? verb.padEnd(9) : `would ${verb}`.padEnd(15)} ${what}`);
let changes = 0;

const adf = (text) => ({ type: 'doc', version: 1, content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) });
const flat = (s) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- seeded issues
async function issuesIn(project) {
  const out = [];
  let nextPageToken;
  do {
    const page = await call('/rest/api/3/search/jql', {
      method: 'POST',
      body: JSON.stringify({ jql: `project = ${project} ORDER BY key ASC`, fields: ['summary', 'description'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }),
    });
    out.push(...(page.issues ?? []));
    nextPageToken = page.nextPageToken;
  } while (nextPageToken);
  return out;
}

const { web, help } = seedRows('A', 'B');
const seedText = new Map([
  ...web.map((r) => [r[0], r[9]]),
  ...help.map((r) => [r[0], r[8]]),
  ...Object.entries(CHANGE_DESCRIPTIONS),
]);

console.log(`Site ${process.env.SITE ?? 'evidence-desk.atlassian.net'}${APPLY ? '' : ' (dry run: nothing is changed; add --apply)'}\n`);
console.log('== Jira');
for (const project of [NW, HELP]) {
  for (const issue of await issuesIn(project)) {
    const summary = issue.fields.summary;
    if (!seedText.has(summary)) continue; // not a seeded issue: leave it alone
    const want = seedText.get(summary);
    if (flat(adfToText(issue.fields.description)) !== flat(want)) {
      say('restore', `${issue.key} description ("${summary}")`);
      changes++;
      if (APPLY) await call(`/rest/api/3/issue/${issue.key}`, { method: 'PUT', body: JSON.stringify({ fields: { description: adf(want) } }) });
    }
    const { comments = [] } = await call(`/rest/api/3/issue/${issue.key}/comment?maxResults=100`);
    for (const c of comments) {
      say('delete', `${issue.key} comment ${c.id}: "${flat(adfToText(c.body)).slice(0, 60)}${flat(adfToText(c.body)).length > 60 ? '…' : ''}"`);
      changes++;
      if (APPLY) await call(`/rest/api/3/issue/${issue.key}/comment/${c.id}`, { method: 'DELETE' });
    }
  }
}

// ---------------------------------------------------------------- Confluence
console.log(`\n== Confluence space ${SPACE}`);
const space = (await call(`/wiki/api/v2/spaces?keys=${encodeURIComponent(SPACE)}&limit=1`)).results?.[0];
if (!space) {
  console.error(`Space ${SPACE} not found.`);
  process.exit(1);
}
const checkout = (
  await call('/rest/api/3/search/jql', {
    method: 'POST',
    body: JSON.stringify({ jql: `project = ${HELP} AND summary ~ "\\"Checkout returning 500 errors\\""`, fields: ['summary'], maxResults: 5 }),
  })
).issues?.find((i) => i.fields.summary === 'Checkout returning 500 errors')?.key;
const seeded = new Map(seedPages(checkout ?? 'HELP-1').map((p) => [p.title, p]));

const pages = [];
for (let cursor; ; ) {
  const res = await call(`/wiki/api/v2/spaces/${space.id}/pages?status=current&limit=100&body-format=storage${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  pages.push(...(res.results ?? []));
  const next = res._links?.next;
  if (!next) break;
  cursor = new URL(next, 'https://x').searchParams.get('cursor');
}
const labelsOf = async (id) => ((await call(`/wiki/rest/api/content/${id}/label`)).results ?? []).map((l) => l.name);

for (const p of pages) {
  if (String(p.id) === String(space.homepageId)) continue;
  const seed = seeded.get(p.title);
  if (seed) {
    if (flat(p.body?.storage?.value) !== flat(seed.body)) {
      say('restore', `"${p.title}" (id ${p.id})`);
      changes++;
      if (APPLY)
        await call(`/wiki/api/v2/pages/${p.id}`, {
          method: 'PUT',
          body: JSON.stringify({ id: p.id, status: 'current', title: p.title, body: { representation: 'storage', value: seed.body }, version: { number: p.version.number + 1, message: 'Restore demo seed' } }),
        });
    }
    continue;
  }
  if (/^Evidence pack /.test(p.title)) continue; // packs the app made: keep
  const labels = await labelsOf(p.id);
  if (labels.includes('policy') || labels.includes('postmortem') || /policy/i.test(p.title)) {
    say('trash', `"${p.title}" (id ${p.id}, labels: ${labels.join(', ') || 'none'})`);
    changes++;
    if (APPLY) await call(`/wiki/api/v2/pages/${p.id}`, { method: 'DELETE' });
  }
}
for (const title of seeded.keys()) if (!pages.some((p) => p.title === title)) console.log(`missing         "${title}": run node scripts/seed-confluence.mjs to recreate it`);

console.log(`\n${changes ? `${changes} change(s) ${APPLY ? 'made' : 'to make. Run again with --apply'}.` : 'Nothing to clean up.'}`);
