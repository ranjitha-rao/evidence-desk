// Resolver for the Evidence Desk page (UI Kit). The page offers the same actions as the
// Rovo agent, so the app works and can be tested on sites without Rovo.
import ResolverModule from '@forge/resolver';
import { runChecks, draftEvidencePack } from './pipeline.js';
import { fetchEvidence, createDraftPage } from './data/fetch.js';
import { createSqlStore } from './store/sql.js';
import { verifyChain } from './security/auditlog.js';

// Works with both the Forge bundler and plain Node ESM (CommonJS default-export interop).
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();
const deps = () => ({ store: createSqlStore(), fetchEvidence, createDraftPage });

// The caller's identity always comes from the Forge context, never from the payload.
resolver.define('runChecks', ({ payload, context }) => runChecks(payload, context, deps()));
resolver.define('draftPack', ({ payload, context }) => draftEvidencePack(payload, context, deps()));
resolver.define('auditLog', async () => {
  const entries = await createSqlStore().listAudit();
  return { entries: entries.slice(-50).reverse(), chain: verifyChain(entries) };
});

export const handler = resolver.getDefinitions();
