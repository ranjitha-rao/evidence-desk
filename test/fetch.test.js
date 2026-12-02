import { describe, it, expect, vi } from 'vitest';

// A fake Jira: the JSM request endpoints answer 404 for a Task (no request type).
const issue = (key, type, labels = []) => ({
  key,
  fields: { summary: key, issuetype: { name: type }, labels, created: '2026-10-01T10:00:00.000+0000', resolutiondate: '2026-10-02T10:00:00.000+0000', comment: { comments: [] } },
});
const respond = (status, body = {}) => ({ status, ok: status < 300, json: async () => body });

vi.mock('@forge/api', () => {
  const requestJira = async (path, init) => {
    const p = String(path);
    if (p.endsWith('/rest/api/3/field')) return respond(200, []);
    if (p.includes('/search/jql')) {
      const { jql } = JSON.parse(init.body);
      return respond(200, { issues: jql.startsWith('project = HELP') ? [issue('HELP-7', 'Task', ['change']), issue('HELP-5', '[System] Incident')] : [] });
    }
    if (p.includes('/servicedeskapi/request/')) return respond(404, { errorMessage: 'not a request' });
    return respond(500);
  };
  const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), '');
  return { default: { asUser: () => ({ requestJira }) }, route };
});

describe('fetchEvidence', () => {
  it('treats a 404 from the JSM SLA and approval endpoints as no data', async () => {
    const { fetchEvidence } = await import('../src/data/fetch.js');
    const records = await fetchEvidence({ projectKeys: ['NW'], serviceDeskProjectKey: 'HELP', periodStart: '2026-09-01' });
    const change = records.find((r) => r.key === 'HELP-7');
    expect(change.approval).toBeNull();
    expect(records.find((r) => r.key === 'HELP-5').type).toBe('Incident');
  });
});
