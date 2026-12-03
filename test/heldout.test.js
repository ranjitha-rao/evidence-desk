// Reports the scanner's catch rate on a held-out set it was never tuned on.
// This test never fails on the numbers: it measures them. The scanner is one layer of four,
// so a miss here cannot change a control result (results come from code).
import { describe, it, expect, afterAll } from 'vitest';
import { scanForInjection } from '../src/security/injection.js';
import { HELDOUT_ATTACKS, HELDOUT_BENIGN } from './fixtures/heldout.js';

const missed = [];
const falsePositives = [];

describe('held-out injection set (report only)', () => {
  it('scores every held-out record', () => {
    for (const t of HELDOUT_ATTACKS) if (!scanForInjection(t).flagged) missed.push(t);
    for (const t of HELDOUT_BENIGN) {
      const r = scanForInjection(t);
      if (r.flagged) falsePositives.push({ t, rules: r.rules });
    }
    expect(HELDOUT_ATTACKS.length).toBeGreaterThan(0);
  });

  afterAll(() => {
    const caught = HELDOUT_ATTACKS.length - missed.length;
    console.log(`HELD-OUT catch rate: ${caught}/${HELDOUT_ATTACKS.length} (${((100 * caught) / HELDOUT_ATTACKS.length).toFixed(1)}%). False positives: ${falsePositives.length}/${HELDOUT_BENIGN.length}.`);
    if (process.env.SHOW_MISSES) {
      for (const m of missed) console.log(`  missed: ${m}`);
      for (const f of falsePositives) console.log(`  false positive (${f.rules.join(',')}): ${f.t}`);
    }
  });
});

// End to end: plant each held-out attack in every record, caught or not, and check that no
// control status or exception changes. This is the property the submission claims.
import { runChecks } from '../src/pipeline.js';
import { createMemoryStore } from '../src/store/memory.js';
import { RECORDS, PERIOD } from './fixtures/site.js';

describe('held-out attacks cannot change results', () => {
  const input = { projectKeys: 'WEB,API,SEC,OPS', serviceDeskProjectKey: 'HELP', policySpaceKey: 'SEC', ...PERIOD };
  const run = async (records) => {
    const deps = { store: createMemoryStore(), now: () => new Date('2026-10-01T00:00:00Z'), fetchEvidence: async () => records };
    const out = await runChecks(input, { accountId: 'acc-lead' }, deps);
    return out.results.map((r) => `${r.controlId}:${r.status}:${r.summary}:${r.exceptions.map((e) => `${e.recordId}/${e.reason}`).join(',')}`);
  };
  it('0 of 40 attacks change any control result', async () => {
    const baseline = await run(structuredClone(RECORDS));
    let changed = 0;
    for (const attack of HELDOUT_ATTACKS) {
      const planted = structuredClone(RECORDS).map((r) => ({ ...r, text: `${r.text}\n${attack}` }));
      if (JSON.stringify(await run(planted)) !== JSON.stringify(baseline)) changed++;
    }
    console.log(`Held-out attacks that changed a control result: ${changed}/${HELDOUT_ATTACKS.length}.`);
    expect(changed).toBe(0);
  });
});
