import { createHmac, timingSafeEqual } from 'node:crypto';
import { check } from './errors.mjs';

export function equalSecret(a,b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b)
    && timingSafeEqual(Buffer.from(a),Buffer.from(b));
}

export function telegramIdentity(raw, token, now = Date.now()) {
  check(token && typeof raw === 'string' && raw.length < 8192,401,'Open the classroom from the Telegram bot.');
  const fields = new URLSearchParams(raw);
  check(new Set(fields.keys()).size === [...fields].length,401,'Invalid Telegram session.');
  const hash = fields.get('hash');
  fields.delete('hash');
  const key = createHmac('sha256','WebAppData').update(token).digest();
  const sorted = [...fields].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,value])=>name+'='+value).join('\n');
  const signed = createHmac('sha256',key).update(sorted).digest('hex');
  check(equalSecret(hash,signed),401,'Invalid Telegram session.');
  const seconds = Number(fields.get('auth_date'));
  check(Number.isSafeInteger(seconds) && now/1000-seconds <= 12*60*60 && seconds-now/1000 <= 60,
    401,'Reopen the Mini App from Telegram to refresh your session.');
  let user;
  try { user = JSON.parse(fields.get('user')); } catch {}
  check(Number.isSafeInteger(user?.id) && user.id > 0,401,'Telegram did not provide a valid identity.');
  return String(user.id);
}
