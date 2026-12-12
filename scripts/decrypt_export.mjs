// Decrypt a password-protected Telegram Desktop export (TGX1 format).
//   EXPORT_PASSWORD='...' node scripts/decrypt_export.mjs "<export dir>" <out dir>
// Writes the export's files (messages.txt, media...) into <out dir>/files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [root, out] = process.argv.slice(2);
const pw = process.env.EXPORT_PASSWORD;
if (!root || !out || !pw) {
  console.error('usage: EXPORT_PASSWORD=... node scripts/decrypt_export.mjs <export dir> <out dir>');
  process.exit(2);
}

const html = fs.readFileSync(path.join(root, 'Telegram Export.html'), 'utf8');
const cfg = JSON.parse(html.match(/id="tgx-config">([^<]+)</)[1]);
const hex = (h) => Buffer.from(h, 'hex');
const exportId = hex(cfg.export);

function keys(password) {
  const master = crypto.pbkdf2Sync(Buffer.from(password.normalize('NFC')), Buffer.from(cfg.kdf.salt, 'base64'), cfg.kdf.iterations, 32, 'sha256');
  const expand = (label) => crypto.createHmac('sha256', master).update(Buffer.concat([Buffer.from(label), Buffer.from([1])])).digest();
  const enc = expand('TGX1 encryption key');
  const mac = expand('TGX1 authentication key');
  const check = crypto.createHmac('sha256', mac).update(Buffer.concat([Buffer.from('TGX1 password check'), exportId])).digest('hex');
  return check === cfg.kdf.check ? { enc, mac } : null;
}

// passwords are often pasted with a trailing space — try both
const k = keys(pw) || keys(pw.trim()) || keys(pw + ' ');
if (!k) { console.error('wrong password'); process.exit(1); }

function chunk(id, n, last) {
  const t = fs.readFileSync(path.join(root, 'data', id.slice(0, 2), `${id}.${n}.js`), 'utf8');
  const b = Buffer.from(t.match(/tgx\("[0-9a-f]+",\d+,"([^"]+)"/)[1], 'base64');
  const ts = b.length - 32;
  const hdr = Buffer.alloc(33);
  Buffer.from('TGX1').copy(hdr, 0);
  exportId.copy(hdr, 4);
  hex(id).copy(hdr, 20);
  hdr.writeUInt32BE(n, 28);
  hdr[32] = last ? 1 : 0;
  const tag = crypto.createHmac('sha256', k.mac).update(hdr).update(b.subarray(0, ts)).digest();
  if (!tag.equals(b.subarray(ts))) throw new Error(`auth failed ${id}.${n}`);
  const d = crypto.createDecipheriv('aes-256-ctr', k.enc, b.subarray(0, 16));
  return Buffer.concat([d.update(b.subarray(16, ts)), d.final()]);
}

const read = (id, count) => Buffer.concat([...Array(count).keys()].map((n) => chunk(id, n, n === count - 1)));
const index = JSON.parse(read(cfg.index.id, cfg.index.chunks).toString());
for (const [p, id, size, count] of index.files) {
  const dst = path.join(out, 'files', p);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, read(id, count));
  console.log(size, p);
}
