import * as chrono from 'chrono-node';

export const HOUR = 3_600_000;
export const ZONE = 'Asia/Kolkata';
const OFFSET = 5.5 * HOUR;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function localDay(time) {
  return new Date(time + OFFSET).toISOString().slice(0, 10);
}

export function quietUntil(time) {
  const timeInDay = ((time + OFFSET) % (24 * HOUR) + 24 * HOUR) % (24 * HOUR);
  if (timeInDay < 7 * HOUR) return time + 7 * HOUR - timeInDay;
  if (timeInDay >= 21 * HOUR) return time + 31 * HOUR - timeInDay;
  return time;
}
export function formatDue(time) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
  }).format(time) + ' IST';
}

export function localInput(value, now) {
  const text = String(value ?? '');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text)) return null;
  const local = Date.parse(text + 'Z');
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 16) !== text) return null;
  const time = local - OFFSET;
  return time > now && time <= now + 365 * 24 * HOUR ? time : null;
}

export function parseDeadline(value, now) {
  const phrase = String(value ?? '').trim().replace(/\b(?:the )?day after(?: tomorrow)?\b/gi,'in 2 days');
  const matches = chrono.casual.parse(phrase, {instant: new Date(now), timezone: 330}, {forwardDate: true});
  const match = matches[0];
  if (matches.length !== 1 || !match || match.end || phrase.length - match.text.length > 8) return null;
  const start = match.start;
  const date = new Date(Date.UTC(start.get('year'), start.get('month') - 1, start.get('day')));
  const weekday = phrase.toLowerCase().match(/\bnext (monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/);
  if (weekday) {
    date.setTime(Date.parse(localDay(now) + 'T00:00:00Z'));
    const fromMonday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - fromMonday + 7 + ((weekdays.indexOf(weekday[1]) + 6) % 7));
  }
  const dayPart = phrase.toLowerCase().match(/\b(morning|afternoon|evening|night)\b/)?.[1];
  const hour = dayPart && !/\d\s*(?::\d|[ap]\.?m)/i.test(phrase)
    ? {morning: 9, afternoon: 15, evening: 18, night: 20}[dayPart]
    : start.isCertain('hour') ? start.get('hour') : 18;
  const minute = start.isCertain('minute') ? start.get('minute') : 0;
  const offset = start.isCertain('timezoneOffset') ? start.get('timezoneOffset') * 60000 : OFFSET;
  const result = date.getTime() + hour * HOUR + minute * 60000 - offset;
  return result > now && result <= now + 365 * 24 * HOUR ? result : null;
}
