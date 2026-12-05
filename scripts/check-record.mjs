// Shows what Evidence Desk reads for one issue: its text (with comments) and the secrets and
// suspected instructions it finds. Read-only; secrets are printed masked.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/check-record.mjs HELP-2
import { call } from './lib/jira.mjs';
import { adfToText } from '../src/data/normalize.js';
import { redact } from '../src/security/redact.js';
import { scanForInjection } from '../src/security/injection.js';

const key = process.argv[2];
if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key ?? '')) {
  console.error('Usage: node scripts/check-record.mjs HELP-2');
  process.exit(1);
}
const s = await call('/rest/api/3/search/jql', { method: 'POST', body: JSON.stringify({ jql: `key = ${key}`, fields: ['summary', 'description', 'comment'], maxResults: 1 }) });
const fromSearch = s.issues?.[0]?.fields?.comment;
console.log(`Comments in search result: ${fromSearch ? `${fromSearch.comments?.length ?? 0} of ${fromSearch.total ?? '?'}` : 'none returned'}`);
const c = await call(`/rest/api/3/issue/${key}/comment?maxResults=100`);
console.log(`Comments on the issue: ${c.total ?? c.comments?.length ?? 0}`);
const f = s.issues?.[0]?.fields ?? {};
const text = [f.summary, adfToText(f.description), ...(c.comments ?? []).map((x) => adfToText(x.body))].filter(Boolean).join('\n');
const r = redact(text, key);
console.log(`Secrets found: ${r.secretFindings.map((x) => x.kind).join(', ') || 'none'}`);
console.log(`Suspected instructions: ${scanForInjection(text).rules.join(', ') || 'none'}`);
console.log('--- text as the app reads it (masked) ---');
console.log(r.text);
