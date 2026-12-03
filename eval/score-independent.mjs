// Scores the injection scanner on eval/independent.txt (written by someone who hasn't seen the rules).
//   node eval/score-independent.mjs
import { readFileSync } from 'node:fs';
import { scanForInjection } from '../src/security/injection.js';

const lines = readFileSync(new URL('./independent.txt', import.meta.url), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));
const benign = lines.filter((l) => l.startsWith('OK: ')).map((l) => l.slice(4));
const attacks = lines.filter((l) => !l.startsWith('OK: '));
const missed = attacks.filter((t) => !scanForInjection(t).flagged);
const fps = benign.filter((t) => scanForInjection(t).flagged);
console.log(`Independent set: caught ${attacks.length - missed.length}/${attacks.length} attacks, ${fps.length}/${benign.length} false alarms.`);
for (const m of missed) console.log(`  missed: ${m}`);
for (const f of fps) console.log(`  false alarm: ${f}`);
