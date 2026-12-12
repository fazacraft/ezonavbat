// Telegram user ids (from the group's export) and bot roles.

export const EZOZA_ID = 38277968415;
export const OWNER_ID = 603799474; // Fazliddin — operator, refill reminders
export const USERBOT_ID = 7493742292; // moviehub userbot that sends the scheduled #tick messages

// Who gets the daily approval DM. While testing: OWNER_ID. Production: EZOZA_ID.
export const APPROVER_ID = OWNER_ID;

// Always admins (in addition to the group's own admins).
export const SUPER_ADMINS = [EZOZA_ID, OWNER_ID];

// Who may send "#tick" / "#ticks_until".
export const TICK_SENDERS = [USERBOT_ID, OWNER_ID];

// Remind the owner to re-run scripts/schedule_ticks.py this many days before ticks run out.
export const REFILL_WARN_DAYS = 7;
