// Lists custom fields whose name matches a filter (default: original|reviewer), with id and type.
//   export ATLASSIAN_EMAIL=... ATLASSIAN_API_TOKEN=...; node scripts/list-fields.mjs [filter]
import { customFields } from './lib/jira.mjs';
const filter = new RegExp(process.argv[2] ?? 'original|reviewer', 'i');
const fields = (await customFields()).filter((f) => filter.test(f.name));
if (!fields.length) console.log(`No custom fields match /${filter.source}/.`);
for (const f of fields) console.log(`${f.id}\t"${f.name}"\ttype=${f.type}\t${f.description ?? ''}`);
