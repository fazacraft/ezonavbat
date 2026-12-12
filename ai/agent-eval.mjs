// Score the dialog agent served by mlx_lm.server (qwen3-duty-ai/scripts/serve.sh <adapter>).
//   node ai/agent-eval.mjs real <db.sqlite>          hand-written cases on the real list (ai/agent-cases.mjs)
//   node ai/agent-eval.mjs synthetic <test.jsonl>    held-out generated dialogs (gen_agent.mjs, another seed)
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as A from '../tgcloud/lib/agent.js';
import * as S from '../tgcloud/lib/schedule.js';
import { agentTurn } from '../tgcloud/lib/ai.js';
import { CASES } from './agent-cases.mjs';

const [kind, path] = process.argv.slice(2);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[‘’'`ʻʼ]/g, '').split(/\s+/).slice(0, 2).join(' ');
const key = (a) => {
  const dates = a.op === 'swap' ? [a.date, a.date2].sort() : a.op === 'remove' || a.op === 'add' ? [] : [a.date, a.date2];
  return [a.op, ...dates.map((d) => d ?? ''), a.op === 'remove' ? '' : norm(a.person)].join('|');
};
const sameActions = (got = [], want = []) => JSON.stringify(got.map(key).sort()) === JSON.stringify(want.map(key).sort());

async function ask(messages) {
  const t0 = Date.now();
  try {
    return { out: await agentTurn(messages, { timeoutMs: 90000 }), ms: Date.now() - t0 };
  } catch (e) {
    return { out: null, err: e.message, ms: Date.now() - t0 };
  }
}

if (kind === 'synthetic') {
  const rows = fs.readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const by = {};
  let ok = 0; let wrongPlan = 0; const ms = [];
  for (const [i, r] of rows.entries()) {
    const msgs = r.messages.slice(0, -1);
    const want = JSON.parse(r.messages.at(-1).content);
    const { out, ms: t } = await ask(msgs);
    ms.push(t);
    let good = !!out && out.mode === want.mode;
    if (good && want.mode === 'plan') good = sameActions(out.actions, want.actions);
    if (good && want.mode === 'ask') good = (out.options || []).length === want.options.length;
    if (good) good = !!out.rule === !!want.rule;
    // the dangerous mistake: a plan that changes the wrong thing (an ask/answer instead is only a delay)
    if (out?.mode === 'plan' && !(want.mode === 'plan' && sameActions(out.actions, want.actions))) wrongPlan++;
    const tag = r.meta.tag;
    by[tag] = by[tag] || [0, 0];
    by[tag][1]++;
    if (good) { ok++; by[tag][0]++; } else if (process.env.V) console.log(`✗ [${tag}] ${msgs.at(-1).content}\n   want ${JSON.stringify(want)}\n   got  ${JSON.stringify(out)}`);
    if ((i + 1) % 50 === 0) process.stderr.write(`${i + 1}/${rows.length} ok=${ok}\n`);
  }
  ms.sort((a, b) => a - b);
  console.log(Object.entries(by).sort().map(([t, [g, n]]) => `${t.padEnd(18)} ${g}/${n}`).join('\n'));
  console.log(`\nTOTAL ${ok}/${rows.length} = ${(100 * ok / rows.length).toFixed(1)}%   wrong plans: ${wrongPlan}   median ${ms[ms.length >> 1]} ms`);
} else {
  const db = new DatabaseSync(path, { readOnly: true });
  const state = JSON.parse(db.prepare("select value from kv where key='state'").get().value);
  const days = Object.fromEntries(db.prepare('select date, status from days').all().map((r) => [r.date, { status: r.status }]));
  const today = '2026-12-12';
  let ok = 0; let wrongPlan = 0;
  for (const c of CASES) {
    const turns = [];
    for (let i = 0; i < (c.turns || []).length; i += 2) turns.push({ role: 'user', content: c.turns[i] }, { role: 'assistant', content: c.turns[i + 1] });
    const people = A.mentioned(state, [...(c.turns || []).filter((_, i) => i % 2 === 0), c.text], today);
    const sys = A.system(state, today, { days, people, rules: c.rules.map((text) => ({ text })) });
    const { out, err, ms } = await ask(A.messages(sys, turns, c.text));
    const e = c.expect;
    const why = [];
    if (!out) why.push(`error ${err}`);
    else {
      if (out.mode !== e.mode) why.push(`mode ${out.mode}`);
      if (e.options && (out.options || []).length !== e.options) why.push(`options ${(out.options || []).length}`);
      if (e.actions) {
        const want = e.actions.map(([op, date, x, date2]) => (op === 'absent' ? { op, date, person: x, date2 } : op === 'swap' ? { op, date, date2: x } : { op, date, person: x }));
        // names: the case gives a surname; accept any table name that starts with it
        const got = (out.actions || []).map((a) => ({ ...a, person: a.person && want.find((w) => w.person && norm(a.person).startsWith(norm(w.person).split(' ')[0])) ? want.find((w) => w.person && norm(a.person).startsWith(norm(w.person).split(' ')[0])).person : a.person }));
        if (!sameActions(got, want)) why.push(`actions ${JSON.stringify(out.actions)}`);
      }
      if (e.text && !e.text.test(out.text || '')) why.push(`text «${out.text}»`);
      if (e.rule && !out.rule) why.push('no rule');
      if (out.mode === 'plan' && e.mode !== 'plan') wrongPlan++;
      if (out.mode === 'plan' && e.mode === 'plan' && why.length) wrongPlan++;
    }
    if (!why.length) ok++;
    console.log(`${why.length ? '✗' : '✓'} ${(ms / 1000).toFixed(1)}s  ${c.text}${c.turns ? '  (dialog)' : ''}${c.rules.length > 1 ? '  [+rule]' : ''}`);
    if (why.length || process.env.V) console.log(`    ${why.join('; ')}\n    ${JSON.stringify(out)}`);
  }
  console.log(`\nREAL ${ok}/${CASES.length}   wrong plans: ${wrongPlan}`);
}
