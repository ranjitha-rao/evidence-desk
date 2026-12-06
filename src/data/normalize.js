// Turns Jira, JSM and Confluence API responses into one flat record shape for the control checks.
// Field names follow the Jira Cloud REST v3 and JSM REST shapes; the spike confirms them on a real site.

const ISSUE_KEY_RE = /\b[A-Z][A-Z0-9_]+-\d+\b/g;

// JSM names its built-in types "[System] Incident", "[System] Change" and so on.
export const workTypeName = (name) => (name ?? '').replace(/^\s*\[system\]\s*/i, '').trim() || null;

export function fromJiraIssue(issue, { fieldIds = {}, source = 'jira' } = {}) {
  const f = issue.fields ?? {};
  const origCreated = fieldIds.originalCreated ? f[fieldIds.originalCreated] : null;
  const origResolved = fieldIds.originalResolved ? f[fieldIds.originalResolved] : null;
  return {
    id: issue.key,
    citeKey: issue.key,
    key: issue.key,
    source,
    type: workTypeName(f.issuetype?.name),
    title: f.summary ?? '',
    text: [f.summary, adfToText(f.description), ...(f.comment?.comments ?? []).map((c) => adfToText(c.body))].filter(Boolean).join('\n'),
    priority: f.priority?.name ?? null,
    labels: f.labels ?? [],
    assignee: f.assignee?.accountId ?? null,
    reviewer: fieldIds.reviewer ? (f[fieldIds.reviewer]?.accountId ?? null) : null,
    // Migrated issues: prefer the dates carried over from the old tool.
    createdAt: origCreated ?? f.created ?? null,
    resolvedAt: f.resolutiondate ? (origResolved ?? f.resolutiondate) : null,
    dateSource: origCreated || origResolved ? 'original-fields' : 'jira',
  };
}

export function withSla(record, slaValues, issue, fieldIds = {}) {
  const origFirst = fieldIds.originalFirstResponse ? issue?.fields?.[fieldIds.originalFirstResponse] : null;
  if (origFirst && record.createdAt) {
    return { ...record, firstResponseMinutes: Math.round((Date.parse(origFirst) - Date.parse(record.createdAt)) / 60000), firstResponseSource: 'original-field' };
  }
  const ttfr = (slaValues ?? []).find((s) => /first response/i.test(s.name ?? ''));
  const cycle = ttfr?.completedCycles?.[0];
  if (cycle) return { ...record, firstResponseMinutes: Math.round(cycle.elapsedTime.millis / 60000), firstResponseSource: 'sla' };
  // No SLA cycle (for example, issues imported with past dates): use the first reply from someone other than the reporter.
  const reporter = issue?.fields?.reporter?.accountId;
  const first = (issue?.fields?.comment?.comments ?? [])
    .filter((c) => c.author?.accountId && c.author.accountId !== reporter)
    .map((c) => Date.parse(c.created))
    .sort((a, b) => a - b)[0];
  const created = Date.parse(record.createdAt ?? issue?.fields?.created);
  return {
    ...record,
    firstResponseMinutes: first ? Math.round((first - created) / 60000) : null,
    firstResponseSource: first ? 'first-comment' : null,
  };
}

export function withApproval(record, approvals) {
  const final = (approvals ?? []).find((a) => a.finalDecision && a.finalDecision !== 'pending');
  return {
    ...record,
    approval: final ? { status: final.finalDecision, decidedAt: final.completedDate?.iso8601 ?? null } : null,
  };
}

export function fromConfluencePage(page) {
  const body = storageToText(page.body?.storage?.value ?? '');
  return {
    id: `CONF:${page.id}`,
    citeKey: `CONF:${page.id}`,
    key: null,
    source: 'confluence',
    type: 'Page',
    title: page.title ?? '',
    text: [page.title, body].filter(Boolean).join('\n'),
    labels: (page.metadata?.labels?.results ?? []).map((l) => l.name),
    updatedAt: page.version?.when ?? null,
    // Keys anywhere in the page: its text, its title, and inside links or Jira macros in the markup.
    linkedKeys: [...new Set([body, page.title ?? '', page.body?.storage?.value ?? ''].flatMap((t) => t.match(ISSUE_KEY_RE) ?? []))],
  };
}

// Atlassian Document Format -> plain text (enough for scanning and excerpts).
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  const inner = (node.content ?? []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}

export function storageToText(html) {
  return String(html)
    .replace(/<(br|\/p|\/h\d|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}
