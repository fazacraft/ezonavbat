// handlers/callback_query.js — inline buttons (approval DM, volunteers, /men).

import { api } from 'sdk';
import { handleCallback, UserError } from '../lib/bot.js';
import { handleDialogCallback, DIALOG_CALLBACKS } from '../lib/dialog.js';

export default async function (cq) {
  let res = {};
  try {
    const kind = String(cq.data || '').split(':')[0];
    res = (await (DIALOG_CALLBACKS.has(kind) ? handleDialogCallback(cq) : handleCallback(cq))) || {};
  } catch (e) {
    if (e instanceof UserError) res = { text: e.message.replace(/<[^>]+>/g, ''), alert: true };
    else {
      console.error(e);
      res = { text: 'Xatolik yuz berdi', alert: true };
    }
  }
  await api.answerCallbackQuery({
    callback_query_id: cq.id,
    text: res.text ? String(res.text).slice(0, 190) : undefined,
    show_alert: !!res.alert,
  }).catch(() => {});
}
