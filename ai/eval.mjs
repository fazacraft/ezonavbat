// Run the parser over ai/cases.mjs and score it.
//   node ai/eval.mjs [model] [--show] [--cases=cases2] [--mlx]
import { understand } from '../tgcloud/lib/ai.js';
import { normalizeName } from '../tgcloud/lib/schedule.js';
import fs from 'node:fs';

const backend = process.argv.includes('--mlx') ? 'mlx' : 'ollama';
const model = backend === 'mlx' ? 'mlx-lora' : process.argv.slice(2).find((a) => !a.startsWith('--')) || 'qwen3:latest';
const show = process.argv.includes('--show');
const setArg = process.argv.find((a) => a.startsWith('--cases='));
const setName = setArg ? setArg.slice(8) : 'cases';
const { CASES, TODAY, CTX } = await import(`./${setName}.mjs`);

const norm = (s) => normalizeName(s || '');
function check(exp, out) {
  const errs = [];
  const intents = [].concat(exp.intent);
  if (!intents.includes(out.intent)) errs.push(`intent ${out.intent} ≠ ${intents.join('|')}`);
  for (const [k, ok] of [['person', 'person'], ['other', 'other_person']]) {
    if (!(k in exp)) continue;
    const opts = [].concat(exp[k]);
    const okAny = opts.some((o) => (o === null ? out[ok] == null : out[ok] != null && norm(out[ok]).includes(norm(o))));
    if (!okAny) errs.push(`${ok} "${out[ok]}" ≠ ${opts.join('|')}`);
  }
  for (const [k, ok] of [['date', 'date'], ['end', 'end_date'], ['reason', 'reason'], ['talk', 'talk']]) {
    if (k in exp && ![].concat(exp[k]).includes(out[ok] ?? null)) errs.push(`${ok} ${out[ok]} ≠ ${[].concat(exp[k]).join('|')}`);
  }
  return errs;
}

// warm up (model load) so latency numbers are fair
await understand('salom', TODAY, CTX, { model, backend }).catch(() => {});

let pass = 0, intentOk = 0, invalid = 0;
const times = [];
const rows = [];
for (const [text, exp] of CASES) {
  const t0 = Date.now();
  let out, errs;
  try {
    out = await understand(text, TODAY, CTX, { model, backend });
    errs = check(exp, out);
  } catch (e) {
    invalid++;
    out = { error: e.message };
    errs = ['invalid: ' + e.message];
  }
  const ms = Date.now() - t0;
  times.push(ms);
  if (!errs.length) pass++;
  if (out.intent && [].concat(exp.intent).includes(out.intent)) intentOk++;
  rows.push({ text, exp, out, errs, ms });
  console.log(`${errs.length ? '✗' : '✓'} ${(ms / 1000).toFixed(1)}s  ${text}${errs.length ? '\n     ' + errs.join('; ') : ''}${show && out.talk ? `  [${out.talk}]` : ''}`);
}
times.sort((a, b) => a - b);
const n = CASES.length;
const summary = `\n${model}: ${pass}/${n} fully correct (${Math.round((pass / n) * 100)}%), intent ${intentOk}/${n}, invalid JSON ${invalid}, ` +
  `latency median ${(times[n >> 1] / 1000).toFixed(1)}s, p90 ${(times[Math.floor(n * 0.9)] / 1000).toFixed(1)}s`;
console.log(summary);
fs.mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL(`./results/${model.replace(/[:/]/g, '_')}${setName === 'cases' ? '' : '.' + setName}.json`, import.meta.url), JSON.stringify({ model, summary, rows }, null, 2));
