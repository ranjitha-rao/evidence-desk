// Lists the site's custom fields so you can check names and types.
//   ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=... node scripts/list-fields.mjs [filter]
const site = process.env.SITE ?? 'evidence-desk.atlassian.net';
const { ATLASSIAN_EMAIL: email, ATLASSIAN_API_TOKEN: token } = process.env;
if (!email || !token) {
  console.error('Set ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN.');
  process.exit(1);
}
const filter = new RegExp(process.argv[2] ?? 'original|reviewer', 'i');
const res = await fetch(`https://${site}/rest/api/3/field`, {
  headers: { Authorization: 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'), Accept: 'application/json' },
});
if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
const fields = (await res.json()).filter((f) => f.custom && filter.test(f.name));
if (!fields.length) console.log(`No custom fields match /${filter.source}/.`);
for (const f of fields) console.log(`${f.id}\t"${f.name}"\ttype=${f.schema?.type}\t${f.schema?.custom ?? ''}`);
