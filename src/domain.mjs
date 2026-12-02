import { createHash, createHmac, randomBytes } from 'node:crypto';
import { check, textValue } from './errors.mjs';
import { formatDue, HOUR, quietUntil } from './time.mjs';

const active = ['assigned', 'acknowledged', 'in_progress', 'blocked', 'needs_revision'];
const digest = (value) => createHash('sha256').update(value).digest('hex');
const workload = `
  SELECT w.*, a.title, a.instructions, a.due, a.version, a.cancelled, a.class_id, a.created,
    c.name AS class_name, p.name AS student, p.telegram_id
  FROM work w JOIN assignments a ON a.id=w.assignment_id
  JOIN classes c ON c.id=a.class_id JOIN people p ON p.id=w.student_id
`;
const missingContext = 'That item is outside your classroom access.';
const rosterQuery = `SELECT p.id,p.name,(p.telegram_id IS NOT NULL) AS linked FROM people p
  JOIN members m ON m.person_id=p.id WHERE m.class_id=? AND m.role='student' ORDER BY p.name`;

export function createDomain(store, {clock = Date.now, appUrl = '', log = console.log} = {}) {
  const {get,all,run,atomic} = store;
  const now = clock;
  function emit(kind, fields = {}) {
    log(JSON.stringify({at: new Date(now()).toISOString(), event: kind, ...fields}));
  }
  function once(key, operation) {
    return atomic(() => {
      const saved = get('SELECT result FROM operations WHERE key=?', key);
      if (saved) return JSON.parse(saved.result);
      const result = operation();
      run('INSERT INTO operations(key,result) VALUES (?,?)', key, JSON.stringify(result));
      return result;
    });
  }
  function actorByTelegram(id) {
    const person = get('SELECT id, school_id, name, telegram_id FROM people WHERE telegram_id=?', String(id));
    return person && {...person, roles: all('SELECT role FROM school_roles WHERE person_id=?', person.id).map(r => r.role)};
  }
  function classroom(actor, id, mode = 'teacher') {
    const row = get('SELECT * FROM classes WHERE id=? AND school_id=?', Number(id), actor.school_id);
    check(row, 403, missingContext);
    if (mode === 'operations' && actor.roles.includes('coordinator')) return row;
    check(get("SELECT 1 FROM members WHERE class_id=? AND person_id=? AND role='teacher'", row.id, actor.id),
      403, missingContext);
    return row;
  }
  function workFor(actor, id, role) {
    const row = get(workload + ' WHERE w.id=?', Number(id));
    check(row, 403, missingContext);
    if (role === 'teacher') classroom(actor, row.class_id);
    else check(row.student_id === actor.id && get(
      "SELECT 1 FROM members WHERE class_id=? AND person_id=? AND role='student'", row.class_id, actor.id),
    403, missingContext);
    return row;
  }
  function assignmentFor(actor, id) {
    const row = get('SELECT * FROM assignments WHERE id=?', Number(id));
    check(row, 403, missingContext);
    classroom(actor, row.class_id);
    return row;
  }
  function activity(kind, {classId, workId = null, actorId = null, assignmentId = null, detail = null}) {
    run(`INSERT INTO events(class_id,work_id,actor,assignment_id,kind,detail,created) VALUES (?,?,?,?,?,?,?)`,
      classId, workId, actorId, assignmentId, kind, detail, now());
    emit(kind, {classId, workId, assignmentId});
  }
  function queue({key, person = null, chat = null, kind, text, work = null, assignment = null,
    markup = null, student = false}) {
    run(`INSERT OR IGNORE INTO outbox(key,to_person,chat,kind,text,work_id,assignment_id,version,next_at,markup)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, key, person, chat, kind, text, work?.id ?? null,
    assignment?.id ?? work?.assignment_id ?? null, assignment?.version ?? work?.version ?? null,
    student ? quietUntil(now()) : now(), markup ? JSON.stringify(markup) : null);
  }
  function assignmentMessage(assignment, work, kind) {
    const titles = {assigned:'New assignment',correction:'Assignment updated',cancelled:'Assignment cancelled'};
    const text = kind === 'cancelled'
      ? `${titles[kind]} · ${assignment.title}`
      : `${titles[kind]} · ${assignment.title}\nDue ${formatDue(assignment.due)}\n\n${assignment.instructions}`;
    const keys = [[{text:'Acknowledge',callback_data:`ack:${work.id}`},{text:'Use in chat',callback_data:`use:${work.id}`}]];
    if (appUrl) keys.push([{text:'Open classroom',web_app:{url:appUrl}}]);
    queue({key:`${kind}:${work.id}:${assignment.version}`, person:work.student_id, kind, text, work, assignment,
      markup: kind === 'cancelled' ? null : {inline_keyboard:keys}, student:true});
  }
  function createClass(actor, body, key) {
    check(actor.roles.some(r => ['teacher','coordinator'].includes(r)), 403, 'You cannot create a class.');
    const name = textValue(body.name, 35, 'a class name');
    const grade = textValue(body.grade, 25, 'a grade');
    return once(key, () => {
      check(!get('SELECT 1 FROM classes WHERE school_id=? AND name=? COLLATE NOCASE',actor.school_id,name),
        409,'That class name is already in use.');
      const id = Number(run('INSERT INTO classes(school_id,grade,name) VALUES (?,?,?)',actor.school_id,grade,name).lastInsertRowid);
      if (actor.roles.includes('teacher')) run("INSERT INTO members VALUES (?,?,'teacher')",id,actor.id);
      return {id};
    });
  }
  function invite(actor, classId, body, key) {
    const role = body.role === 'teacher' ? 'teacher' : 'student';
    if (role === 'teacher') check(actor.roles.includes('coordinator'),403,'Only a coordinator can invite a teacher.');
    const cls = classroom(actor, classId, role === 'teacher' ? 'operations' : 'teacher');
    const secret = get("SELECT value FROM bot_meta WHERE key='invite_secret'")?.value;
    const signingKey = secret || randomBytes(32).toString('hex');
    if (!secret) run("INSERT OR IGNORE INTO bot_meta VALUES ('invite_secret',?)",signingKey);
    const code = createHmac('sha256',signingKey).update(key).digest('base64url').slice(0,24);
    const result = once(key, () => {
      let personId = Number(body.personId);
      if (personId) {
        check(get(`SELECT 1 FROM members m JOIN people p ON p.id=m.person_id
          WHERE m.person_id=? AND m.class_id=? AND m.role=? AND p.telegram_id IS NULL`,personId,cls.id,role),
        409,'Select an unlinked roster member in this class.');
      } else {
        const name = textValue(body.name, 60, 'a roster name');
        check(!get(`SELECT 1 FROM members m JOIN people p ON p.id=m.person_id
          WHERE m.class_id=? AND m.role=? AND p.name=? COLLATE NOCASE`,cls.id,role,name),
        409,'That name is already on this roster. Reissue the existing invite.');
        personId = Number(run('INSERT INTO people(school_id,name) VALUES (?,?)',cls.school_id,name).lastInsertRowid);
        run('INSERT INTO members VALUES (?,?,?)',cls.id,personId,role);
        if (role === 'teacher') run("INSERT INTO school_roles VALUES (?,'teacher')",personId);
      }
      run('UPDATE invites SET revoked_at=? WHERE person_id=? AND used_at IS NULL AND revoked_at IS NULL',now(),personId);
      run('INSERT INTO invites(token_hash,class_id,person_id,role,expires) VALUES (?,?,?,?,?)',
        digest(code),cls.id,personId,role,now()+72*HOUR);
      return {personId};
    });
    return {...result,code};
  }
  function link(telegramId, token, key) {
    const code = textValue(token, 60, 'an invite code');
    return once(key, () => {
      const inv = get(`SELECT i.*,p.telegram_id,c.name AS class_name FROM invites i
        JOIN people p ON p.id=i.person_id JOIN classes c ON c.id=i.class_id AND c.school_id=p.school_id
        JOIN members m ON m.class_id=i.class_id AND m.person_id=i.person_id AND m.role=i.role
        WHERE i.token_hash=?`,digest(code));
      check(inv && !inv.used_at && !inv.revoked_at && inv.expires > now(), 400,
        'This invite is invalid, expired or already used. Ask your teacher for a new one.');
      check(!actorByTelegram(telegramId) && !inv.telegram_id, 409,
        'This Telegram account or roster seat is already linked. Ask the coordinator to check the roster.');
      run('UPDATE people SET telegram_id=? WHERE id=?',String(telegramId),inv.person_id);
      run('UPDATE invites SET used_at=? WHERE token_hash=?',now(),digest(code));
      return {className:inv.class_name, role:inv.role};
    });
  }
  function publish(actor, classId, body, key) {
    const cls = classroom(actor, classId);
    const title = textValue(body.title, 100, 'an assignment title');
    const instructions = textValue(body.instructions, 1500, 'instructions');
    return once(key, () => {
      check(Number.isSafeInteger(body.due) && body.due > now() && body.due <= now()+8760*HOUR, 400,
        'Choose a future deadline within the next year.');
      const roster = all(rosterQuery, cls.id).map(r => r.id);
      const chosen = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(Number))] : roster;
      check(chosen.length && chosen.every(id => roster.includes(id)), 400, 'Select students from this class.');
      const id = Number(run(`INSERT INTO assignments(class_id,author_id,title,instructions,due,created)
        VALUES (?,?,?,?,?,?)`,cls.id,actor.id,title,instructions,body.due,now()).lastInsertRowid);
      for (const studentId of chosen) {
        const workId = Number(run('INSERT INTO work(assignment_id,student_id,changed) VALUES (?,?,?)',
          id,studentId,now()).lastInsertRowid);
        assignmentMessage({id,title,instructions,due:body.due,version:1},{id:workId,student_id:studentId},'assigned');
      }
      activity('assignment_created',{classId:cls.id,actorId:actor.id,assignmentId:id});
      return {id};
    });
  }
  function revise(actor, id, body, key) {
    const initial = assignmentFor(actor, id);
    return once(key, () => {
      const row = assignmentFor(actor, id);
      check(!row.cancelled, 409, 'This assignment was cancelled.');
      check(body.version === row.version, 409, 'This assignment changed. Refresh before editing it.');
      const cancel = body.cancel === true;
      const due = body.due ?? row.due;
      check(cancel || due === row.due || (Number.isSafeInteger(due) && due > now() && due <= now()+8760*HOUR),
        400, 'Choose a future deadline within the next year.');
      const instructions = body.instructions === undefined ? row.instructions : textValue(body.instructions,1500,'instructions');
      if (!cancel && due === row.due && instructions === row.instructions) return {id:row.id,version:row.version};
      const next = {...row, due,instructions,version:row.version+1};
      run('UPDATE assignments SET due=?,instructions=?,version=?,cancelled=? WHERE id=?',
        due,instructions,next.version,cancel ? now() : null,row.id);
      const kind = cancel ? 'cancelled' : 'correction';
      for (const work of all('SELECT * FROM work WHERE assignment_id=?',row.id)) assignmentMessage(next,work,kind);
      activity(cancel ? 'assignment_cancelled' : 'assignment_updated',
        {classId:initial.class_id,actorId:actor.id,assignmentId:row.id});
      return {id:row.id,version:next.version};
    });
  }
  function progress(actor, id, status, note, key) {
    workFor(actor,id,'student');
    check(['acknowledged','in_progress','blocked'].includes(status),400,'Choose a progress status.');
    const detail = note ? textValue(note,500,'a short update') : null;
    return once(key, () => {
      const row = workFor(actor,id,'student');
      check(!row.cancelled && active.includes(row.status),409,'This assignment cannot receive progress updates.');
      if (status === 'acknowledged' && row.status !== 'assigned') {
        if (!row.ack_at) run('UPDATE work SET ack_at=? WHERE id=?',now(),row.id);
        return {status:row.status};
      }
      const next = status === 'acknowledged' && row.ack_at ? row.ack_at : now();
      run('UPDATE work SET status=?,note=?,ack_at=?,changed=? WHERE id=?',status,detail,next,now(),row.id);
      activity(status,{classId:row.class_id,actorId:actor.id,workId:row.id,assignmentId:row.assignment_id,detail});
      return {status};
    });
  }
  function submit(actor, id, body, attachment, key) {
    workFor(actor,id,'student');
    const content = body ? textValue(body,3000,'your submission') : null;
    check(content || attachment,400,'Add text, a photo or a PDF.');
    const hash = digest(attachment?.bytes ?? content);
    return once(key, () => {
      const row = workFor(actor,id,'student');
      check(!row.cancelled,409,'This assignment was cancelled.');
      const prior = get('SELECT id FROM submissions WHERE work_id=? AND fingerprint=?',row.id,hash);
      if (prior) return {id:prior.id,duplicate:true};
      check(active.includes(row.status),409,'Your teacher already has your work. Wait for feedback before resubmitting.');
      const result = run(`INSERT INTO submissions(work_id,body,kind,name,mime,bytes,preview,photo_note,fingerprint,created)
        VALUES (?,?,?,?,?,?,?,?,?,?)`,row.id,content,attachment?.kind ?? null,attachment?.name ?? null,
      attachment?.mime ?? null,attachment?.bytes ?? null,attachment?.preview ?? null,attachment?.note ?? null,hash,now());
      run("UPDATE work SET status='submitted',ack_at=coalesce(ack_at,?),changed=? WHERE id=?",now(),now(),row.id);
      activity('submission_received',{classId:row.class_id,actorId:actor.id,workId:row.id,assignmentId:row.assignment_id});
      return {id:Number(result.lastInsertRowid),duplicate:false};
    });
  }
  function review(actor,id,body,key) {
    workFor(actor,id,'teacher');
    const content = textValue(body.body,1200,'feedback');
    const verdict = body.verdict;
    check(['completed','needs_revision'].includes(verdict),400,'Choose complete or revision requested.');
    return once(key, () => {
      const row = workFor(actor,id,'teacher');
      const latest = get('SELECT id FROM submissions WHERE work_id=? ORDER BY id DESC LIMIT 1',row.id);
      check(!row.cancelled && row.status === 'submitted' && latest?.id === Number(body.submissionId),409,
        'Refresh and review the latest submitted work.');
      const feedbackId = Number(run(`INSERT INTO feedback(work_id,submission_id,teacher_id,body,verdict,created)
        VALUES (?,?,?,?,?,?)`,row.id,latest.id,actor.id,content,verdict,now()).lastInsertRowid);
      run('UPDATE work SET status=?,changed=? WHERE id=?',verdict,now(),row.id);
      queue({key:`feedback:${feedbackId}`,person:row.student_id,work:row,kind:'feedback',
        text:`Feedback · ${row.title}\n${verdict==='completed'?'Completed':'Revision requested'}\n\n${content}`,student:true});
      activity('feedback_saved',{classId:row.class_id,actorId:actor.id,workId:row.id,assignmentId:row.assignment_id});
      return {id:feedbackId,status:verdict};
    });
  }
  function workDetail(actor, id, role) {
    const {telegram_id, ...row} = workFor(actor,id,role);
    return {...row, submissions:all(`SELECT id,body,kind,name,photo_note,created,preview IS NOT NULL AS has_preview
      FROM submissions WHERE work_id=? ORDER BY id DESC`,row.id),
    feedback:all(`SELECT f.id,f.body,f.verdict,f.created,p.name AS teacher FROM feedback f
      JOIN people p ON p.id=f.teacher_id WHERE f.work_id=? ORDER BY f.id DESC`,row.id),
    reminders:all("SELECT text,sent_at FROM outbox WHERE work_id=? AND kind='reminder' AND sent_at IS NOT NULL ORDER BY id DESC",row.id)};
  }
  function attachment(actor,id,role,preview) {
    const row = get('SELECT work_id,name,mime,bytes,preview FROM submissions WHERE id=?',Number(id));
    check(row,403,missingContext);
    workFor(actor,row.work_id,role);
    const bytes = preview ? row.preview : row.bytes;
    check(bytes,404,'This attachment is unavailable.');
    return {bytes, mime: preview ? 'image/jpeg' : row.mime, name:row.name};
  }
  function classesFor(actor) {
    return all(`SELECT c.id,c.name,c.grade FROM classes c JOIN members m ON m.class_id=c.id
      WHERE c.school_id=? AND m.person_id=? AND m.role='teacher' ORDER BY c.name`,actor.school_id,actor.id);
  }
  function studentWork(actor) {
    return all(workload + ` JOIN members m ON m.class_id=a.class_id AND m.person_id=w.student_id AND m.role='student'
      WHERE w.student_id=? ORDER BY a.cancelled IS NOT NULL,a.due,w.id`,actor.id).map(({telegram_id,...row}) => row);
  }
  function attentionReason(row) {
    if (row.cancelled || row.status === 'completed') return null;
    if (row.status === 'blocked') return 'blocked';
    if (row.status === 'submitted') return 'review';
    if (!row.telegram_id) return 'unlinked';
    if (row.due <= now()) return 'overdue';
    if (row.status === 'assigned' && (now()-row.changed >= 24*HOUR || row.due-now() <= 24*HOUR)) return 'silent';
    return null;
  }
  function board(actor,id) {
    const cls = classroom(actor,id);
    const items = all(workload+' WHERE a.class_id=? ORDER BY a.due,p.name',cls.id);
    const priority = ['blocked','overdue','review','silent','unlinked'];
    const anonymize = ({telegram_id,...row}) => ({...row,linked:Boolean(telegram_id)});
    const attention = items.map(row => ({...anonymize(row),reason:attentionReason(row)})).filter(row => row.reason)
      .sort((a,b) => priority.indexOf(a.reason)-priority.indexOf(b.reason) || a.due-b.due);
    return {classroom:cls, students:all(rosterQuery,cls.id), attention, work:items.map(anonymize),
      assignments:all('SELECT * FROM assignments WHERE class_id=? ORDER BY id DESC',cls.id),
      recent:all(`SELECT e.kind,e.created,p.name AS actor,a.title,w.student_id FROM events e
        LEFT JOIN people p ON p.id=e.actor LEFT JOIN assignments a ON a.id=e.assignment_id
        LEFT JOIN work w ON w.id=e.work_id WHERE e.class_id=? ORDER BY e.id DESC LIMIT 12`,cls.id)};
  }
  function teachers(actor) {
    check(actor.roles.includes('coordinator'),403,'Coordinator access is required.');
    return all(`SELECT p.id,p.name,(p.telegram_id IS NOT NULL) AS linked FROM people p JOIN school_roles r
      ON r.person_id=p.id AND r.role='teacher' WHERE p.school_id=? ORDER BY p.name`,actor.school_id);
  }
  function assignTeacher(actor,classId,teacherId,key) {
    check(actor.roles.includes('coordinator'),403,'Coordinator access is required.');
    const cls = classroom(actor,classId,'operations');
    check(teachers(actor).some(t=>t.id===Number(teacherId)),403,missingContext);
    return once(key,()=>{
      run("INSERT OR IGNORE INTO members VALUES (?,?,'teacher')",cls.id,Number(teacherId));
      return {id:Number(teacherId)};
    });
  }
  function operations(actor) {
    check(actor.roles.includes('coordinator'),403,'Coordinator access is required.');
    return all(`SELECT c.id,c.name,c.grade,
      (SELECT count(*) FROM members WHERE class_id=c.id AND role='teacher') AS teachers,
      (SELECT count(*) FROM members WHERE class_id=c.id AND role='student') AS students
      FROM classes c WHERE c.school_id=? ORDER BY c.name`,actor.school_id)
      .map(cls => {
        const rows = all(workload+' WHERE a.class_id=? AND a.cancelled IS NULL',cls.id);
        return {...cls, attention:rows.filter(attentionReason).length, completed:rows.filter(r=>r.status==='completed').length,
          assigned:rows.length};
      });
  }
  return {store,now,emit,once,actorByTelegram,classroom,workFor,assignmentFor,activity,queue,attentionReason,
    createClass,invite,link,publish,revise,progress,submit,review,workDetail,attachment,classesFor,studentWork,board,operations,teachers,assignTeacher};
}
