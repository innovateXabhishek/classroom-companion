import { formatDue, HOUR, localDay, quietUntil } from './time.mjs';

const styles = {
  blocked:'Share the exact step you’re stuck on so your teacher can help.',
  silent:'Have you seen this assignment? Acknowledge it when you can.',
  due:'Due soon. Send your work or tell your teacher how it’s going.',
  overdue:'This is past the deadline. Please submit or send an update.',
  revision:'You have feedback to work through. Ask your teacher if you need help.'
};
const eligible = new Set(['assigned','acknowledged','in_progress','blocked','needs_revision']);

function reason(row, now) {
  if (!eligible.has(row.status) || row.cancelled || !row.telegram_id) return null;
  if (row.status === 'blocked') return 'blocked';
  if (row.due <= now) return 'overdue';
  if (row.status === 'needs_revision') return now-row.changed >= 4*HOUR ? 'revision' : null;
  if (row.status === 'assigned' && (now-row.changed >= 24*HOUR || row.due-now <= 24*HOUR)) return 'silent';
  if (row.due-now <= 12*HOUR) return 'due';
  return null;
}

export function reminderWorker(domain, model, transport) {
  const {store,now} = domain;
  const {all,get,run,atomic} = store;
  const query = `SELECT w.*,a.class_id,a.version,a.title,a.due,a.cancelled,p.telegram_id FROM work w
    JOIN assignments a ON a.id=w.assignment_id JOIN people p ON p.id=w.student_id
    JOIN members m ON m.person_id=w.student_id AND m.class_id=a.class_id AND m.role='student'`;
  const copyCache = new Map();
  let delivering = null;
  let ticking = null;

  async function copy(kind) {
    const cached = copyCache.get(kind);
    if (cached?.until > now()) return cached.text;
    const text = await model.reminder(kind) || styles[kind];
    copyCache.set(kind,{text,until:now()+HOUR});
    return text;
  }
  async function schedule(classId = null) {
    const candidates = all(query + (classId ? ' WHERE a.class_id=?' : ''),...(classId ? [classId] : []));
    const picks = [];
    for (const row of candidates) {
      const kind = reason(row,now());
      if (!kind) continue;
      const key = `reminder:${row.id}:${row.version}:${kind}`;
      if (get('SELECT 1 FROM reminder_keys WHERE key=?',key)) continue;
      if (get(`SELECT 1 FROM outbox WHERE work_id=? AND kind='reminder' AND dropped_at IS NULL
        AND ((sent_at IS NULL AND version=?) OR sent_at>?)`,row.id,row.version,now()-18*HOUR)) continue;
      picks.push({row,kind,key});
    }
    const language = Object.fromEntries(await Promise.all([...new Set(picks.map(p=>p.kind))]
      .map(async kind=>[kind,await copy(kind)])));
    let count = 0;
    for (const {row,kind,key} of picks) {
      count += atomic(() => {
        const latest = get(query+' WHERE w.id=?',row.id);
        if (!latest || latest.version !== row.version || reason(latest,now()) !== kind) return 0;
        if (!run('INSERT OR IGNORE INTO reminder_keys VALUES (?,?,?,?)',key,row.id,kind,now()).changes) return 0;
        domain.queue({key,person:row.student_id,work:row,kind:'reminder',student:true,
          text:`${row.title}\nDue ${formatDue(row.due)}\n${language[kind]}`});
        return 1;
      });
    }
    return count;
  }

  function drop(row) {
    return atomic(() => {
      run('UPDATE outbox SET dropped_at=? WHERE id=?',now(),row.id);
      if (row.kind === 'reminder') run('DELETE FROM reminder_keys WHERE key=?',row.key);
    });
  }
  async function deliver() {
    if (delivering) return delivering;
    delivering = (async () => {
      const pending = all(`SELECT o.*, p.telegram_id FROM outbox o LEFT JOIN people p ON p.id=o.to_person
        WHERE next_at<=? AND sent_at IS NULL AND dropped_at IS NULL AND (chat IS NOT NULL OR p.telegram_id IS NOT NULL)
        ORDER BY next_at,id LIMIT 60`,now());
      let sent = 0;
      for (const row of pending) {
        const student = ['assigned','correction','cancelled','reminder','feedback'].includes(row.kind);
        const notBefore = student ? quietUntil(now()) : now();
        if (notBefore > now()) { run('UPDATE outbox SET next_at=? WHERE id=?',notBefore,row.id); continue; }
        const latest = row.work_id ? get(query+' WHERE w.id=?',row.work_id) : null;
        if (row.work_id && !latest) { drop(row); continue; }
        if (['assigned','correction','cancelled','reminder'].includes(row.kind) && latest.version !== row.version) {
          drop(row); continue;
        }
        if (row.kind==='reminder' && row.key.split(':').at(-1) !== reason(latest,now())) { drop(row); continue; }
        try {
          await transport.send(row.chat || row.telegram_id,row.text,row.markup ? JSON.parse(row.markup) : undefined);
          atomic(() => {
            run('UPDATE outbox SET sent_at=? WHERE id=?',now(),row.id);
            if (row.kind==='reminder') {
              domain.activity('reminder_sent',{classId:latest.class_id,workId:latest.id,assignmentId:latest.assignment_id});
            }
          });
          if (row.kind==='feedback') domain.emit('feedback_sent',{workId:row.work_id});
          sent++;
        } catch (error) {
          const tries = row.attempts+1;
          const rawRetry = Number(error.retryAfter);
          const retryAfter = rawRetry > 0 ? Math.min(rawRetry,86400) * 1000 : Math.min(60*60_000, 30_000 * (2 ** Math.min(tries-1,10)));
          run('UPDATE outbox SET attempts=?,next_at=? WHERE id=?',tries,now()+retryAfter,row.id);
          domain.emit('telegram_delivery_failure',{kind:row.kind,outboxId:row.id,attempts:tries});
        }
      }
      return sent;
    })().finally(()=>{delivering=null;});
    return delivering;
  }
  function tick() {
    if (!ticking) ticking = (async () => {
      await deliver();
      await schedule();
      await deliver();
    })().finally(()=>{ticking=null;});
    return ticking;
  }
  async function manual(actor,classId) {
    const cls = domain.classroom(actor,classId);
    await deliver();
    const queued = await schedule(cls.id);
    await deliver();
    return {queued, day:localDay(now()), quiet:quietUntil(now())>now()};
  }
  return {tick,manual,schedule,deliver};
}
