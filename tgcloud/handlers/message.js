// handlers/message.js — commands, scheduled #tick wake-ups, typed answers.

import { api } from 'sdk';
import { handleTick, handleCommand, handlePending, handleDocument, handleGroupJoin, botUsername, UserError } from '../lib/bot.js';
import { getKV, delKV, loadState, saveState } from '../lib/store.js';

const PENDING_TTL_MS = 15 * 60 * 1000;
import { SUPER_ADMINS } from '../lib/config.js';
import { handleFreeText } from '../lib/chat.js';
import { showRules } from '../lib/dialog.js';
import { context } from '../lib/bot.js';

export default async function (message) {
  if (!message.from || message.from.is_bot) return;

  if (message.migrate_to_chat_id) {
    const state = await loadState();
    if (state.groupId === message.chat.id) {
      state.groupId = message.migrate_to_chat_id;
      await saveState(state);
    }
    return;
  }

  const text = (message.text || '').trim();
  try {
    // someone joined the group (the message comes from whoever added them) → ask E'zoza about the list
    if (message.new_chat_members && message.chat.type !== 'private') {
      await handleGroupJoin(message);
      return;
    }

    if (message.chat.type === 'private' && text.startsWith('#') && (await handleTick(message))) return;

    // The bot is E'zoza's tool: nobody else can use it (in the group it stays silent).
    if (!SUPER_ADMINS.includes(message.from.id)) {
      if (message.chat.type === 'private') {
        await api.sendMessage({ chat_id: message.chat.id, text: "Bu bot navbatchilik jadvalini yuritish uchun, undan faqat E'zoza foydalanadi. Savollar bo'lsa, E'zozaga yozing." });
      }
      return;
    }

    if (text.startsWith('/')) {
      const [head, ...args] = text.split(/\s+/);
      const [cmd, at] = head.slice(1).split('@');
      if (at && at.toLowerCase() !== (await botUsername()).toLowerCase()) return;
      if (cmd.toLowerCase() === 'qoidalar') { await showRules(await context(message.from.id), message); return; }
      await handleCommand(message, cmd.toLowerCase().replace(/['‘’ʻʼ`]/g, ''), args, text.slice(head.length).trim());
      return;
    }

    if (message.chat.type === 'private' && message.document) {
      await handleDocument(message);
      return;
    }

    if (message.chat.type === 'private') {
      let pending = await getKV(`pending:${message.from.id}`);
      // a step left open (e.g. /shablon never finished) must not swallow later messages
      if (pending && !(Date.now() - (pending.at || 0) < PENDING_TTL_MS)) {
        await delKV(`pending:${message.from.id}`);
        pending = null;
      }
      if (pending) await handlePending(message, pending);
      else if (process.env.AI === '1' && text) await handleFreeText(message); // local model (Ollama)
      else await api.sendMessage({ chat_id: message.chat.id, text: 'Buyruqlar ro\'yxati: /help' });
    }
  } catch (e) {
    const userFacing = e instanceof UserError;
    if (!userFacing) console.error(e);
    if (userFacing || message.chat.type === 'private') {
      await api.sendMessage({
        chat_id: message.chat.id,
        text: userFacing ? e.message : "Xatolik yuz berdi, keyinroq qayta urinib ko'ring.",
        parse_mode: 'HTML',
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      }).catch(() => {});
    }
  }
}
