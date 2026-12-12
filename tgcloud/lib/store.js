// Database access. Everything else works on plain objects.

import { db } from 'sdk';
import { eq, desc } from 'sdk/db';
import { kv, links, days, history } from '../schema.js';
import { initialState, migrateState } from './schedule.js';
import { SEED_LINKS } from './seed.js';

export async function getKV(key) {
  const row = await db.select().from(kv).where(eq(kv.key, key)).get();
  return row ? row.value : null;
}

export async function setKV(key, value) {
  await db.insert(kv).values({ key, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();
}

export async function delKV(key) {
  await db.delete(kv).where(eq(kv.key, key)).run();
}

export async function loadState() {
  let state = await getKV('state');
  if (state && state.v !== 2) {
    state = migrateState(state);
    await setKV('state', state);
  }
  if (!state) {
    state = initialState();
    await setKV('state', state);
    for (const [userId, name] of SEED_LINKS) {
      const pid = state.people.indexOf(name);
      if (pid >= 0) {
        await db.insert(links).values({ userId, pid, display: 'seed' })
          .onConflictDoNothing({ target: links.userId }).run();
      }
    }
  }
  return state;
}

export function saveState(state) {
  return setKV('state', state);
}

/** Map pid → Telegram user id (the most recently linked account wins). */
export async function linkMap() {
  const rows = await db.select().from(links).all();
  rows.sort((a, b) => (a.createdAt?.getTime?.() ?? 0) - (b.createdAt?.getTime?.() ?? 0));
  const map = new Map();
  for (const r of rows) map.set(r.pid, r.userId);
  return map;
}

export async function pidOfUser(userId) {
  const row = await db.select().from(links).where(eq(links.userId, userId)).get();
  return row ? row.pid : null;
}

export async function linkUser(userId, pid, display, linkedBy) {
  const createdAt = new Date();
  await db.insert(links).values({ userId, pid, display, linkedBy, createdAt })
    .onConflictDoUpdate({ target: links.userId, set: { pid, display, linkedBy, createdAt } }).run();
}

export async function getDay(date) {
  return (await db.select().from(days).where(eq(days.date, date)).get()) || { date, status: 'new' };
}

export async function patchDay(date, patch) {
  const cur = await db.select().from(days).where(eq(days.date, date)).get();
  if (cur) await db.update(days).set(patch).where(eq(days.date, date)).run();
  else await db.insert(days).values({ date, ...patch }).run();
}

export async function logHistory(actor, action, text) {
  await db.insert(history).values({ actor, action, payload: { text } }).run();
}

export async function recentHistory(n = 10) {
  return db.select().from(history).orderBy(desc(history.id)).limit(n).all();
}
