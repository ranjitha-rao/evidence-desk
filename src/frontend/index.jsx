import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, Heading, Inline, Label, Lozenge, SectionMessage, Stack, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const STATUS = { pass: 'success', fail: 'removed', no_evidence: 'default' };
const DEFAULTS = { projectKeys: 'NW', serviceDeskProjectKey: 'HELP', policySpaceKey: 'SECURITY', periodStart: '2026-09-01', periodEnd: '2026-12-31' };

function Field({ name, label, value, onChange }) {
  return (
    <Box>
      <Label labelFor={name}>{label}</Label>
      <Textfield id={name} name={name} value={value} onChange={(e) => onChange(name, e.target.value)} />
    </Box>
  );
}

const App = () => {
  const [form, setForm] = useState(DEFAULTS);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState(null);
  const [pack, setPack] = useState(null);
  const [audit, setAudit] = useState(null);
  const [error, setError] = useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const loadAudit = () => invoke('auditLog').then(setAudit).catch((e) => setError(String(e.message ?? e)));
  useEffect(() => { loadAudit(); }, []);

  const runChecks = async () => {
    setBusy(true); setError(null); setPack(null);
    try {
      const out = await invoke('runChecks', form);
      if (out.error) setError(out.error); else setRun(out);
      await loadAudit();
    } catch (e) { setError(String(e.message ?? e)); }
    setBusy(false);
  };

  const draft = async () => {
    setBusy(true); setError(null);
    try {
      const out = await invoke('draftPack', { runId: run.runId, spaceKey: form.policySpaceKey });
      if (out.error) setError(out.error); else setPack(out);
      await loadAudit();
    } catch (e) { setError(String(e.message ?? e)); }
    setBusy(false);
  };

  const rows = (run?.results ?? []).map((r) => ({
    key: r.controlId,
    cells: [
      { key: 'id', content: r.controlId },
      { key: 'title', content: r.title },
      { key: 'fw', content: `${r.frameworks.soc2} / ${r.frameworks.iso27001}` },
      { key: 'status', content: <Lozenge appearance={STATUS[r.status]}>{r.status.replace('_', ' ')}</Lozenge> },
      { key: 'summary', content: r.summary },
      { key: 'exceptions', content: r.exceptions.map((e) => `${e.recordId ?? ''} ${e.reason}`.trim()).join('; ') || 'None' },
    ],
  }));

  const auditRows = (audit?.entries ?? []).map((e) => ({
    key: String(e.seq),
    cells: [
      { key: 'seq', content: String(e.seq) },
      { key: 'at', content: e.at.replace('T', ' ').slice(0, 19) },
      { key: 'action', content: e.action },
      { key: 'records', content: String(e.recordIds.length) },
      { key: 'outcome', content: e.outcome.rejected ? `Rejected: ${e.outcome.rejected}` : e.outcome.runId ? `Run ${e.outcome.runId.slice(0, 8)}` : e.outcome.pageId ? `Draft page ${e.outcome.pageId}` : '' },
      { key: 'hash', content: e.hash.slice(0, 12) },
    ],
  }));

  return (
    <Stack space="space.300">
      <Text>Checks SOC 2 and ISO 27001 controls against your Jira, Jira Service Management and Confluence records. Results are computed by code from records you can see.</Text>

      <Inline space="space.200" shouldWrap>
        <Field name="projectKeys" label="Jira project keys" value={form.projectKeys} onChange={set} />
        <Field name="serviceDeskProjectKey" label="Service desk project" value={form.serviceDeskProjectKey} onChange={set} />
        <Field name="policySpaceKey" label="Confluence space" value={form.policySpaceKey} onChange={set} />
        <Field name="periodStart" label="Period start" value={form.periodStart} onChange={set} />
        <Field name="periodEnd" label="Period end" value={form.periodEnd} onChange={set} />
      </Inline>
      <Inline space="space.100">
        <Button appearance="primary" onClick={runChecks} isDisabled={busy}>{busy ? 'Working...' : 'Run control checks'}</Button>
        {run && <Button onClick={draft} isDisabled={busy}>Draft evidence pack</Button>}
      </Inline>

      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {pack && (
        <SectionMessage appearance="success">
          <Text>Draft page created in Confluence. Review and publish it there. {pack.pageUrl ?? ''}</Text>
        </SectionMessage>
      )}

      {run && (
        <Stack space="space.200">
          <Heading as="h2">Results</Heading>
          {run.coverageWarnings?.length > 0 && (
            <SectionMessage appearance="error" title="Results are incomplete">
              {run.coverageWarnings.map((w) => (
                <Text key={w}>{w}</Text>
              ))}
            </SectionMessage>
          )}
          {run.injectionWarnings.length > 0 && (
            <SectionMessage appearance="warning" title="Records with suspected instructions">
              <Text>{run.injectionWarnings.map((w) => `${w.recordId} (${w.rules.join(', ')})`).join('; ')}. Their text is treated as data and cannot change a result.</Text>
            </SectionMessage>
          )}
          <DynamicTable
            head={{ cells: ['Control', 'Title', 'SOC 2 / ISO', 'Status', 'Result', 'Exceptions'].map((c) => ({ key: c, content: c })) }}
            rows={rows}
          />
        </Stack>
      )}

      <Heading as="h2">Audit log</Heading>
      {audit && (
        <SectionMessage appearance={audit.chain.ok ? 'success' : 'error'}>
          <Text>{audit.chain.ok ? `Hash chain intact across ${audit.chain.entries} entries.` : `Chain broken at entry ${audit.chain.brokenAt}: ${audit.chain.reason}`}</Text>
        </SectionMessage>
      )}
      <DynamicTable
        head={{ cells: ['#', 'Time (UTC)', 'Action', 'Records', 'Outcome', 'Hash'].map((c) => ({ key: c, content: c })) }}
        rows={auditRows}
        emptyView="No actions yet."
      />
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
