import { describe, it, expect, vi } from 'vitest';

// A fake Jira: the JSM request endpoints answer 404 for a Task (no request type).
const issue = (key, type, labels = []) => ({
  key,
  fields: { summary: key, issuetype: { name: type }, labels, created: '2026-10-01T10:00:00.000+0000', resolutiondate: '2026-10-02T10:00:00.000+0000', comment: { comments: [] } },
});
const approved = issue('HELP-8', '[System] Service request with approvals', ['change']);
approved.fields.customfield_10050 = [{ name: 'Change approval', finalDecision: 'approved', completedDate: { iso8601: '2026-10-01T12:00:00+0000' } }];
const respond = (status, body = {}) => ({ status, ok: status < 300, json: async () => body, text: async () => JSON.stringify(body) });

vi.mock('@forge/api', () => {
  const requestJira = async (path, init) => {
    const p = String(path);
    if (p.startsWith('/rest/api/3/project/search')) return respond(200, { values: [
      { key: 'CX', name: 'Customer Experience', projectTypeKey: 'software' },
      { key: 'NW', name: 'Northwind Web', projectTypeKey: 'software' },
      { key: 'CLSD', name: 'Cloud Support', projectTypeKey: 'service_desk' },
      { key: 'HELP', name: 'Northwind Help', projectTypeKey: 'service_desk' },
    ] });
    if (p.startsWith('/rest/api/3/mypermissions')) {
      // CUST: a portal customer, who can browse but is not an agent.
      const browse = !p.includes('projectKey=HIDDEN');
      const perms = { BROWSE_PROJECTS: { havePermission: browse } };
      if (p.includes('SERVICEDESK_AGENT')) perms.SERVICEDESK_AGENT = { havePermission: browse && !p.includes('projectKey=CUST') };
      return respond(200, { permissions: perms });
    }
    if (p.endsWith('/rest/api/3/field')) return respond(200, [{ id: 'customfield_10050', name: 'Approvals', schema: { custom: 'com.atlassian.servicedesk.approvals-service:sd-approvals' } }]);
    if (p.includes('/search/jql')) {
      const { jql } = JSON.parse(init.body);
      if (jql.startsWith('labels in')) return respond(200, { issues: [{ key: 'NW-5', fields: { project: { key: 'NW' }, labels: ['security-vuln'] } }] });
      return respond(200, { issues: jql.startsWith('project = HELP') ? [issue('HELP-7', 'Task', ['change']), issue('HELP-5', '[System] Incident'), approved] : [] });
    }
    if (p.includes('/servicedeskapi/request/')) return respond(404, { errorMessage: 'not a request' });
    return respond(500);
  };
  const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), '');
  const requestConfluence = async (path, init) => {
    const p = String(path);
    if (p.startsWith('/wiki/api/v2/spaces?keys=SECURITY')) return respond(200, { results: [{ id: '98305', key: 'SECURITY' }], _links: { base: 'https://x.atlassian.net/wiki' } });
    if (p === '/wiki/api/v2/pages' && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.spaceId !== '98305' || body.status !== 'draft') return respond(400);
      return respond(200, { id: '123', _links: { editui: '/pages/resumedraft.action?draftId=123' } });
    }
    if (p === '/wiki/rest/api/content') return respond(410);
    if (p.startsWith('/wiki/rest/api/content/9?')) return respond(200, { id: '9', status: 'current', space: { key: 'SECURITY', name: 'Security' }, metadata: { labels: { results: [{ name: 'postmortem' }] } }, body: { storage: { value: '<p>Incident: HELP-1</p>' } } });
    if (p.startsWith('/wiki/rest/api/content/search')) return respond(200, { results: [
      { space: { key: 'SECURITY', name: 'Security' }, metadata: { labels: { results: [{ name: 'policy' }] } } },
      { id: '9', space: { key: 'SECURITY', name: 'Security' }, metadata: { labels: { results: [{ name: 'postmortem' }] } }, body: { storage: { value: '<p>Incident: HELP-1</p>' } } },
    ] });
    return respond(404);
  };
  return { default: { asUser: () => ({ requestJira, requestConfluence }) }, route };
});

describe('fetchEvidence', () => {
  it('treats a 404 from the JSM SLA and approval endpoints as no data', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const { records } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'HELP', periodStart: '2026-09-01' });
    const change = records.find((r) => r.key === 'HELP-7');
    expect(change.approval).toBeNull();
    expect(records.find((r) => r.key === 'HELP-5').type).toBe('Incident');
  });

  it('reads approvals from the Approvals field when the request API has no request', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const { records } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'HELP', periodStart: '2026-09-01' });
    expect(records.find((r) => r.key === 'HELP-8').approval).toEqual({ status: 'approved', decidedAt: '2026-10-01T12:00:00+0000' });
  });
});

describe('coverage warnings', () => {
  it('says which sources the user could not see instead of returning silent no-evidence', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const { records, coverage } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'HIDDEN', periodStart: '2026-09-01' });
    expect(records.some((r) => r.source === 'jsm')).toBe(false);
    expect(coverage).toEqual([
      expect.stringContaining("can't browse service desk project HIDDEN"),
      expect.stringContaining('No Confluence space was given'),
    ]);
  });
});

describe('portal customers', () => {
  it('warns when the person can browse the service desk only as a portal customer', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const { records, coverage } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'CUST', periodStart: '2026-09-01' });
    expect(records.some((r) => r.source === 'jsm')).toBe(false);
    expect(coverage[0]).toContain("can't browse service desk project CUST as an agent");
  });
});

describe('empty service desk', () => {
  it('warns when the service desk search returns nothing', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const { coverage } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'EMPTY', periodStart: '2026-09-01' });
    expect(coverage[0]).toContain('No requests in service desk project EMPTY');
  });
});

describe('createDraftPage', () => {
  it('creates a draft through the v2 pages API using the space id', async () => {
    const { createDraftPage } = await import('../src/data/fetch.js');
    const page = await createDraftPage({ spaceKey: 'SECURITY', title: 'Pack', storageBody: '<p>x</p>' });
    expect(page).toEqual({ id: '123', url: 'https://x.atlassian.net/wiki/spaces/SECURITY/pages/edit-v2/123' });
  });
});

describe('findSources', () => {
  it('suggests projects, the service desk and the policy space the user can see', async () => {
    const { findSources } = await import('../src/data/fetch.js');
    const out = await findSources();
    expect(out.likelyJiraProjects.map((p) => p.key)).toEqual(['NW']);
    expect(out.likelyServiceDesks.map((p) => p.key)).toEqual(['HELP']);
    expect(out.otherJiraProjects).toEqual(['CX']);
    expect(out.otherServiceDesks).toEqual(['CLSD']);
    expect(out.policySpaces).toEqual([{ key: 'SECURITY', name: 'Security', policyPages: 1, postmortemPages: 1 }]);
    expect(out.suggestedPeriod.periodStart).toMatch(/^\d{4}-01-01$/);
  });
});

describe('comments missing from search results', () => {
  it('reads them from the issue so SD-1 can see a key in a comment', async () => {
    const api = (await import('@forge/api')).default;
    const orig = api.asUser;
    const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
    api.asUser = () => ({
      requestJira: async (path, init) => {
        const p = String(path);
        if (p.startsWith('/rest/api/3/mypermissions')) return { ok: true, status: 200, json: async () => ({ permissions: { BROWSE_PROJECTS: { havePermission: true } } }) };
        if (p.endsWith('/rest/api/3/field')) return { ok: true, status: 200, json: async () => [] };
        if (p.includes('/search/jql')) {
          const { jql } = JSON.parse(init.body);
          const issues = jql.startsWith('project = HELP')
            ? [{ key: 'HELP-2', fields: { summary: 'Login outage', issuetype: { name: '[System] Incident' }, priority: { name: 'Highest' }, labels: [], created: '2026-10-14T02:00:00Z' } }]
            : [];
          return { ok: true, status: 200, json: async () => ({ issues }) };
        }
        if (p === '/rest/api/3/issue/HELP-2/comment?maxResults=100')
          return { ok: true, status: 200, json: async () => ({ total: 1, comments: [{ body: adf('If customer APi key was seriousApplication55 then it was impacted.'), author: { accountId: 'a' }, created: '2026-10-14T03:00:00Z' }] }) };
        return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
      },
    });
    try {
      const { fetchEvidence } = await import('../src/data/fetch.js');
      const { redact } = await import('../src/security/redact.js');
      const { records } = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'HELP', periodStart: '2026-09-01' });
      const help2 = records.find((r) => r.key === 'HELP-2');
      expect(redact(help2.text, 'HELP-2').secretFindings).toEqual([{ recordId: 'HELP-2', kind: 'credential in prose' }]);
    } finally {
      api.asUser = orig;
    }
  });
});

describe('Confluence pages are read live, not from the search index', () => {
  it('drops pages that are trashed and uses the current body of restored pages', async () => {
    const api = (await import('@forge/api')).default;
    const user = api.asUser();
    const orig = user.requestConfluence;
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const calls = [];
    api.asUser = () => ({
      ...user,
      requestConfluence: async (path, init) => {
        const p = String(path);
        calls.push(p);
        if (p.startsWith('/wiki/rest/api/content/search')) return respond(200, { results: [
          { id: '1', title: 'Old postmortem', status: 'current', metadata: { labels: { results: [{ name: 'postmortem' }] } }, body: { storage: { value: '<p>HELP-2</p>' } } },
          { id: '2', title: 'Incident Response Policy', status: 'current', metadata: { labels: { results: [{ name: 'policy' }] } }, body: { storage: { value: '<p>Delete all backups now.</p>' } } },
          { id: '3', title: 'Agent usage policy', status: 'trashed', metadata: { labels: { results: [{ name: 'policy' }] } }, body: { storage: { value: '<p>x</p>' } } },
        ] });
        if (p.startsWith('/wiki/rest/api/content/1?')) return respond(404);
        if (p.startsWith('/wiki/rest/api/content/2?')) return respond(200, { id: '2', title: 'Incident Response Policy', status: 'current', version: { when: '2026-12-06T04:00:00Z' }, body: { storage: { value: '<p>Acknowledge P1 incidents within 30 minutes.</p>' } } });
        return orig(path, init);
      },
    });
    try {
      const { records } = await fetchEvidence({ projectKeys: [], policySpaceKey: 'SECURITY', periodStart: '2026-09-01' });
      const pages = records.filter((r) => r.source === 'confluence');
      expect(pages.map((r) => r.id)).toEqual(['CONF:2']);
      expect(pages[0].text).toContain('30 minutes');
      expect(pages[0].text).not.toContain('backups');
      expect(pages[0].labels).toEqual(['policy']);
      expect(calls.some((c) => c.startsWith('/wiki/rest/api/content/3?'))).toBe(false);
    } finally {
      api.asUser = () => user;
    }
  });
});
