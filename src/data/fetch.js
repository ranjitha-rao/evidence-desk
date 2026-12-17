// Reads evidence as the person who asked (asUser), so the agent only ever sees records
// that person can already open. Nothing here uses asApp for reads.
import api, { route } from '@forge/api';
import { fromJiraIssue, withSla, withApproval, fromConfluencePage } from './normalize.js';
import { isChangeRequest } from '../controls/catalog.js';

const MAX_ISSUES = 200;
const MAX_PAGES = 100;
const JIRA_FIELDS = ['summary', 'description', 'issuetype', 'priority', 'labels', 'assignee', 'created', 'resolutiondate', 'comment'];

// Search results may leave comments out or cut them short, so read them from the issue itself
// when they are missing or incomplete. Secrets and planted text often sit in comments.
async function withAllComments(issue) {
  const c = issue.fields?.comment;
  if (c && Array.isArray(c.comments) && (c.total ?? c.comments.length) <= c.comments.length) return issue;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/comment?maxResults=100`);
  if (!res.ok) return issue;
  const body = await res.json();
  return { ...issue, fields: { ...issue.fields, comment: { comments: body.comments ?? [], total: body.total } } };
}

// Confluence search answers from an index that can lag behind edits, restores and the trash by
// several minutes, so a page just trashed or restored can come back with old text. Each hit is
// read again by id (v1 content GET, which only returns current pages) so checks see live content.
// Pages that are gone or not current are dropped.
async function livePages(results) {
  const out = [];
  for (const hit of results ?? []) {
    if (hit.status && hit.status !== 'current') continue;
    if (!hit.id) {
      out.push(hit);
      continue;
    }
    const res = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content/${hit.id}?status=current&expand=version,metadata.labels,body.storage,space`);
    if (res.status === 404 || res.status === 410) continue;
    if (!res.ok) {
      out.push(hit); // cannot refresh: keep the search copy rather than lose evidence
      continue;
    }
    const live = await res.json();
    if (live.status && live.status !== 'current') continue;
    out.push({ ...hit, ...live, space: live.space ?? hit.space, metadata: live.metadata?.labels ? live.metadata : hit.metadata });
  }
  return out;
}

async function json(res, what) {
  if (res.status === 401 || res.status === 403) throw new Error(`No permission to read ${what}`);
  if (!res.ok) throw new Error(`Could not read ${what} (HTTP ${res.status})`);
  return res.json();
}

// The JSM request endpoints (SLA, approvals) answer 404 for issues that have no request type,
// such as a Task created in the service project. That means "no SLA or approval data", not an error.
async function optionalJson(res, what) {
  if (res.status === 404) return { values: [] };
  return json(res, what);
}

// Custom fields are found by name. The "Original ..." fields hold dates carried over when issues
// were migrated from another tool; Jira sets created/resolved to the import time.
const FIELD_NAMES = {
  reviewer: 'code reviewer',
  originalCreated: 'original created',
  originalResolved: 'original resolved',
  originalFirstResponse: 'original first response',
};
// Case, extra spaces, underscores and hyphens are ignored when matching field names.
export const normFieldName = (s) => String(s ?? '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();

async function findFields() {
  const fields = await json(await api.asUser().requestJira(route`/rest/api/3/field`), 'Jira fields');
  // If names repeat, prefer the Date Time field (the reviewer is a user field, so this only affects dates).
  const pick = (name) => {
    const matches = fields.filter((f) => normFieldName(f.name) === name);
    return (matches.find((f) => f.schema?.type === 'datetime') ?? matches[0])?.id ?? null;
  };
  const ids = Object.fromEntries(Object.entries(FIELD_NAMES).map(([k, name]) => [k, pick(name)]));
  // JSM's "Approvals" field, found by its type because the name can be translated.
  ids.approvals = fields.find((f) => /sd-approvals$/.test(f.schema?.custom ?? ''))?.id ?? null;
  return ids;
}

async function searchJql(jql, fields) {
  const out = [];
  let nextPageToken;
  do {
    const body = { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) };
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const page = await json(res, 'Jira issues');
    out.push(...(page.issues ?? []));
    nextPageToken = page.nextPageToken;
  } while (nextPageToken && out.length < MAX_ISSUES);
  return out.slice(0, MAX_ISSUES);
}

// Inputs reaching here have passed src/security/validate.js, so keys match strict patterns
// and are safe to place inside JQL and CQL.
// Can the person asking browse this project? Reads run as that person, so a project they can't
// open (or can only see their own requests in) silently yields no evidence. We say so instead.
async function canBrowse(projectKey, { asAgent = false } = {}) {
  const perms = asAgent ? 'BROWSE_PROJECTS,SERVICEDESK_AGENT' : 'BROWSE_PROJECTS';
  let res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${perms}`);
  // A site without that permission key answers 400: fall back to Browse alone (the empty-search warning still applies).
  if (!res.ok && asAgent) res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS`);
  if (!res.ok) return false;
  const body = await res.json();
  if (body.permissions?.BROWSE_PROJECTS?.havePermission !== true) return false;
  // JSM grants Browse Projects to portal customers too, but a customer's searches return only
  // their own requests. So for a service desk the person must also be an agent.
  if (asAgent && body.permissions?.SERVICEDESK_AGENT) return body.permissions.SERVICEDESK_AGENT.havePermission === true;
  return true;
}

export async function fetchEvidence({ projectKeys, serviceDeskProjectKey, policySpaceKey, periodStart }) {
  const fieldIds = await findFields();
  const extra = Object.values(fieldIds).filter(Boolean);
  const records = [];
  const coverage = [];
  const since = periodStart;

  const visible = [];
  for (const key of projectKeys) {
    if (await canBrowse(key)) visible.push(key);
    else coverage.push(`You can't browse Jira project ${key}, so its records were not checked.`);
  }

  // The JQL window uses Jira's own dates, which are never earlier than the original ones,
  // so migrated issues are still found. The checks then filter by the effective dates.
  const jiraIssues = !visible.length ? [] : await searchJql(
    `project in (${visible.join(',')}) AND (resolved >= "${since}" OR labels in (security-vuln, access-review)) ORDER BY created ASC`,
    [...JIRA_FIELDS, ...extra],
  );
  for (const i of jiraIssues) records.push(fromJiraIssue(await withAllComments(i), { fieldIds }));

  if (!serviceDeskProjectKey) {
    coverage.push('No service desk project was given, so change approvals (CM-2) and incidents (IR-1, IR-2) were not checked.');
  } else if (!(await canBrowse(serviceDeskProjectKey, { asAgent: true }))) {
    coverage.push(`You can't browse service desk project ${serviceDeskProjectKey} as an agent, so its change requests and incidents were not checked. Ask a ${serviceDeskProjectKey} admin to add you to the Service Desk Team role.`);
  } else {
    const jsmIssues = await searchJql(
      // No issuetype clause: JSM type names vary ("Incident" vs "[System] Incident"), and an
      // unknown name makes the whole JQL fail. Types are filtered after normalizing below.
      `project = ${serviceDeskProjectKey} AND created >= "${since}" ORDER BY created ASC`,
      [...JIRA_FIELDS, 'reporter', ...extra],
    );
    if (!jsmIssues.length) {
      coverage.push(`No requests in service desk project ${serviceDeskProjectKey} since ${since} were visible to you, so change approval (CM-2) and incident (IR-1, IR-2) results may be incomplete.`);
    }
    for (const found of jsmIssues) {
      const issue = await withAllComments(found);
      let rec = fromJiraIssue(issue, { source: 'jsm', fieldIds });
      const change = isChangeRequest(rec);
      if (rec.type !== 'Incident' && !change) continue;
      if (rec.type === 'Incident') {
        const sla = await optionalJson(await api.asUser().requestJira(route`/rest/servicedeskapi/request/${issue.key}/sla`), 'SLA data');
        rec = withSla(rec, sla.values, issue, fieldIds);
      } else if (change) {
        // The Approvals field holds the same data as the request API, and also works for issues
        // created from Jira's Create button, which have no request type (the request API answers 404).
        let approvals = fieldIds.approvals ? issue.fields?.[fieldIds.approvals] : null;
        if (!Array.isArray(approvals) || !approvals.length) {
          approvals = (await optionalJson(await api.asUser().requestJira(route`/rest/servicedeskapi/request/${issue.key}/approval`), 'approvals')).values;
        }
        rec = withApproval(rec, approvals);
      }
      records.push(rec);
    }
  }

  if (policySpaceKey) {
    const cql = `space = "${policySpaceKey}" AND type = page AND label in ("policy", "postmortem")`;
    const res = await api
      .asUser()
      .requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=${MAX_PAGES}&expand=version,metadata.labels,body.storage`);
    const pages = await livePages((await json(res, 'Confluence pages')).results);
    records.push(...pages.map(fromConfluencePage));
    if (!pages.length) coverage.push(`No pages labeled policy or postmortem were visible to you in Confluence space ${policySpaceKey}.`);
  } else {
    coverage.push('No Confluence space was given, so policies (PL-1) and postmortems (IR-2) were not checked.');
  }

  return { records, coverage };
}

// Creates the evidence pack as a DRAFT page. A person reviews and publishes it in Confluence;
// the agent can never publish on its own.
export async function createDraftPage({ spaceKey, title, storageBody }) {
  // Confluence's v1 content API answers 410 Gone for page creation, so this uses v2,
  // which needs the space id rather than its key.
  const spaces = await json(await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`), 'the Confluence space');
  const spaceId = spaces.results?.[0]?.id;
  if (!spaceId) throw new Error(`Confluence space ${spaceKey} was not found, or you can't see it`);
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId, status: 'draft', title, body: { representation: 'storage', value: storageBody } }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`Could not create the draft page with the v2 pages API (HTTP ${res.status}) ${detail}`.trim());
  }
  const page = await res.json();
  const base = page._links?.base ?? spaces._links?.base ?? '';
  // A plain path with no query string: the resumedraft link carries "&", which chat renderers
  // escape to "&amp;", and the link then fails. The edit-v2 path opens drafts directly.
  return { id: page.id, url: base ? `${base}/spaces/${encodeURIComponent(spaceKey)}/pages/edit-v2/${page.id}` : null };
}

// Lists what the person asking can see, so the agent can suggest keys instead of making them type them.
// Read-only and user-scoped, like every other read.
export async function findSources() {
  const projects = await json(await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=50&orderBy=key`), 'Jira projects');
  const all = (projects.values ?? []).map((p) => ({ key: p.key, name: p.name, type: p.projectTypeKey }));

  // Policy spaces, and the issue keys their postmortems link to.
  const cql = 'type = page AND label in ("policy", "postmortem")';
  const pages = await json(
    await api.asUser().requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=100&expand=space,metadata.labels,body.storage`),
    'Confluence pages',
  );
  const spaces = new Map();
  const linkedProjects = new Set();
  for (const pg of await livePages(pages.results)) {
    const k = pg.space?.key;
    if (!k) continue;
    const sp = spaces.get(k) ?? { key: k, name: pg.space.name, policyPages: 0, postmortemPages: 0 };
    const labels = (pg.metadata?.labels?.results ?? []).map((l) => l.name);
    if (labels.includes('policy')) sp.policyPages++;
    if (labels.includes('postmortem')) {
      sp.postmortemPages++;
      for (const key of fromConfluencePage(pg).linkedKeys) linkedProjects.add(key.split('-')[0]);
    }
    spaces.set(k, sp);
  }

  // Projects that hold audit evidence: security or access-review labels, a code reviewer, or a
  // JSM request labeled change. This narrows a busy site to the projects worth checking.
  const signal = new Map();
  const bump = (key, why) => signal.set(key, new Set([...(signal.get(key) ?? []), why]));
  const fieldIds = await findFields().catch(() => ({}));
  const reviewerClause = fieldIds.reviewer ? ` OR cf[${fieldIds.reviewer.replace('customfield_', '')}] is not EMPTY` : '';
  const hits = await searchJql(`labels in (security-vuln, access-review, change)${reviewerClause} ORDER BY updated DESC`, ['project', 'labels']).catch(() => []);
  for (const i of hits) {
    const key = i.fields?.project?.key;
    if (!key) continue;
    for (const l of i.fields.labels ?? []) if (['security-vuln', 'access-review', 'change'].includes(l)) bump(key, `label ${l}`);
    if (reviewerClause) bump(key, 'issues with a code reviewer');
  }
  for (const key of linkedProjects) bump(key, 'linked from a postmortem page');

  const withSignals = (p) => ({ ...p, signals: [...(signal.get(p.key) ?? [])] });
  const software = all.filter((p) => p.type !== 'service_desk').map(withSignals);
  const desks = all.filter((p) => p.type === 'service_desk').map(withSignals);
  const likely = (list) => list.filter((p) => p.signals.length);
  const year = new Date().getUTCFullYear();
  return {
    note:
      'Use the likely lists. If a likely list has exactly the items to use, run the checks and say which keys you used. ' +
      'If a likely list is empty, or there are several likely service desks or spaces, ask the user to choose, showing the likely ones first. Never propose every project.',
    likelyJiraProjects: likely(software),
    likelyServiceDesks: likely(desks),
    policySpaces: [...spaces.values()],
    otherJiraProjects: software.filter((p) => !p.signals.length).map((p) => p.key),
    otherServiceDesks: desks.filter((p) => !p.signals.length).map((p) => p.key),
    suggestedPeriod: { periodStart: `${year}-01-01`, periodEnd: `${year}-12-31`, note: 'Current calendar year. Checks only count what has already happened.' },
  };
}

// Pages labeled policy in one space, as the person asking.
export async function fetchPolicies({ spaceKey }) {
  // Labeled pages, plus pages titled "... policy" that nobody has labeled yet.
  const cql = `space = "${spaceKey}" AND type = page AND (label = "policy" OR title ~ "policy")`;
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=${MAX_PAGES}&expand=version,metadata.labels,body.storage`);
  return (await livePages((await json(res, 'Confluence policy pages')).results)).map(fromConfluencePage);
}
