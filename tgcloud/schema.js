import { table, integer, text, boolean, json, index, sql } from 'sdk/db';

// Single JSON documents: 'state' (rotation, overrides, absences, debts, groupId, ...)
// and 'pending:<userId>' (a conversation step waiting for typed input).
export const kv = table('kv', {
  key: text('key').primaryKey(),
  value: json('value'),
});

// Telegram user ↔ roster person (pid = index in state.people).
export const links = table('links', {
  userId: integer('user_id').primaryKey(),
  pid: integer('pid').notNull(),
  display: text('display'),
  linkedBy: integer('linked_by'),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  pidIdx: index('idx_links_pid').on(t.pid),
}));

// One row per duty day: approval status and the messages that belong to it.
export const days = table('days', {
  date: text('date').primaryKey(), // YYYY-MM-DD, Asia/Tashkent
  status: text('status').default('new'), // new | pending | approved | none
  pid: integer('pid'),
  approvedBy: integer('approved_by'),
  dmChat: integer('dm_chat'),
  dmMsg: integer('dm_msg'),
  groupMsg: integer('group_msg'),
  volunteerMsg: integer('volunteer_msg'),
  morningDone: boolean('morning_done').default(false),
  eveningDone: boolean('evening_done').default(false),
});

export const history = table('history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: integer('at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  actor: integer('actor'),
  action: text('action').notNull(),
  payload: json('payload'),
});
