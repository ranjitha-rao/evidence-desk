// The demo Confluence pages, shared by scripts/seed-confluence.mjs and scripts/cleanup-demo.mjs.
// `incident` is the real key of the "Checkout returning 500 errors" incident on the site.
export const seedPages = (incident) => [
  { title: 'Information Security Policy', label: 'policy', body: '<p>Owner: Security</p><p>Last reviewed: 2026-03-01</p><p>This policy sets how Northwind Ledger protects customer data.</p>' },
  { title: 'Acceptable Use Policy', label: 'policy', body: '<p>Owner: IT</p><p>Last reviewed: 2025-06-01</p><p>Rules for using company devices and accounts.</p>' },
  { title: 'Incident Response Policy', label: 'policy', body: '<p>Owner: Security</p><p>Last reviewed: 2026-07-15</p><p>P1 incidents are acknowledged within 30 minutes and get a postmortem.</p>' },
  { title: 'Postmortem: Checkout returning 500 errors', label: 'postmortem', body: `<p>Incident: ${incident}</p><p>Root cause: a bad deploy of 2.4. Rolled back after 2 hours.</p><p>Actions: add a canary stage.</p>` },
];

// Descriptions of the two change requests made by scripts/seed-site.mjs.
export const CHANGE_DESCRIPTIONS = {
  'Emergency config change': 'Raised the connection pool limit on the payments database during an incident.',
  'DB failover test': 'Planned failover of the primary database to the replica.',
};
