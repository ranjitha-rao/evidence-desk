// Forge entry points: wires the pipeline to real Atlassian APIs and Forge SQL.
import { runChecks, draftEvidencePack, readPolicies as readPoliciesPipeline } from './pipeline.js';
import { fetchEvidence, createDraftPage, findSources as findSourcesData, fetchPolicies } from './data/fetch.js';
import { createSqlStore } from './store/sql.js';
import { verifyChain } from './security/auditlog.js';
import { CONTROLS, INCIDENT_LEVELS } from './controls/catalog.js';

const deps = () => ({ store: createSqlStore(), fetchEvidence, createDraftPage, fetchPolicies });

// Rovo actions receive (payload, context); the person's accountId comes from context,
// never from an input the agent filled in.
export const runControlChecks = (payload, context) => runChecks(payload, context ?? payload?.context, deps());

export const draftPack = (payload, context) => draftEvidencePack(payload, context ?? payload?.context, deps());

export const listControls = () => ({
  controls: CONTROLS.map(({ id, title, frameworks }) => ({ id, title, soc2: frameworks.soc2, iso27001: frameworks.iso27001 })),
  incidentTargets: Object.fromEntries(Object.entries(INCIDENT_LEVELS).map(([p, l]) => [p, `acknowledged within ${l.ackText}`])),
});

// Admin page resolver: returns the log and whether its hash chain is intact.
export const auditLog = async () => {
  const entries = await createSqlStore().listAudit();
  return { entries: entries.slice(-200), chain: verifyChain(entries) };
};

// Suggests project, service desk and space keys the person can see. Errors become a message the agent can relay.
export const findSources = async () => {
  try {
    return await findSourcesData();
  } catch (e) {
    return { error: String(e.message ?? e).slice(0, 200) };
  }
};

export const readPolicies = (payload, context) => readPoliciesPipeline(payload, context ?? payload?.context, deps());
