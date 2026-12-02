import { createHash } from 'node:crypto';
import { check, Problem, textValue } from './errors.mjs';
import { buildAttachment, MAX_FILE } from './photos.mjs';
import { formatDue } from './time.mjs';

export function telegramTransport(token) {
  const base = `https://api.telegram.org/bot${token}`;
  async function call(method,body = {},timeout = 12000) {
    const response = await fetch(base+'/'+method,{method:'POST',signal:AbortSignal.timeout(timeout),
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await response.json();
    if (!data.ok) {
      const error = Error('telegram_'+data.error_code);
      error.retryAfter = data.parameters?.retry_after;
      throw error;
    }
    return data.result;
  }
  async function file(id) {
    const metadata = await call('getFile',{file_id:id});
    check(metadata?.file_path && !metadata.file_path.includes('..') && !(metadata.file_size > MAX_FILE),400,
      'Telegram could not provide this file, or it is larger than 5 MB.');
    const url = `https://api.telegram.org/file/bot${token}/`+metadata.file_path;
    const response = await fetch(url,{signal:AbortSignal.timeout(12000)});
    check(response.ok && response.body,400,'Telegram could not download that file. Please resend it.');
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.byteLength;
      check(total<=MAX_FILE,400,'Files must be 5 MB or smaller.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  return {call,file,send:(id,text,markup)=>call('sendMessage',{chat_id:id,text,reply_markup:markup}),
    answer:(id,text)=>call('answerCallbackQuery',{callback_query_id:id,text})};
}

function draftKey(token) {
  return 'draft:'+token;
}

export function createBot(domain, model, transport, worker, {appUrl = ''} = {}) {
  const {store,now} = domain;
  const {get,all,run} = store;
  const miniapp = appUrl ? {inline_keyboard:[[{text:'Open classroom',web_app:{url:appUrl}}]]} : null;
  let serial = Promise.resolve();

  function context(tg,field,id) {
    run(`INSERT INTO telegram_context(telegram_id,${field}) VALUES (?,?)
      ON CONFLICT(telegram_id) DO UPDATE SET ${field}=excluded.${field}`,tg,id);
  }
  function selectedClass(actor, explicit) {
    const last = get('SELECT class_id FROM telegram_context WHERE telegram_id=?',actor.telegram_id)?.class_id;
    const choices = domain.classesFor(actor);
    if (explicit === undefined && last) return domain.classroom(actor,last);
    const found = explicit ? choices.find(c=>c.name.toLowerCase()===explicit.toLowerCase() || String(c.id)===explicit)
      : choices.length===1 ? choices[0] : null;
    check(found,403,choices.length ? 'Choose an authorised class with /class followed by its name.' : 'You have no assigned teaching class.');
    return domain.classroom(actor,found.id);
  }
  function selectedWork(actor,explicit,reply,includeSubmitted = false) {
    if (explicit) return domain.workFor(actor,explicit,'student');
    const callback = reply?.reply_markup?.inline_keyboard?.flat().find(b=>b.callback_data?.startsWith('ack:'));
    if (callback) return domain.workFor(actor,callback.callback_data.slice(4),'student');
    const last = get('SELECT work_id FROM telegram_context WHERE telegram_id=?',actor.telegram_id)?.work_id;
    const open = domain.studentWork(actor).filter(row=>!row.cancelled && !['submitted','completed'].includes(row.status));
    const prior = includeSubmitted && last ? domain.studentWork(actor)
      .find(row=>row.id===last && row.status==='submitted' && !row.cancelled) : null;
    const selected = open.find(row=>row.id===last) || prior || (open.length===1 ? open[0] : null);
    check(selected,409,open.length ? 'Choose which assignment with /work and /use followed by its number.' :
      'You have no open assignments for this action. Use /work to see your list.');
    return selected;
  }
  function confirmDraft(actor,token,key) {
    const entry = get('SELECT value FROM bot_meta WHERE key=?',draftKey(token));
    check(entry,400,'This draft expired. Start again with /assign.');
    const draft = JSON.parse(entry.value);
    check(draft.actor===actor.id && draft.expires>now(),403,'This draft expired or belongs to a different teacher.');
    const result = domain.publish(actor,draft.classId,draft.proposal,'draft_publish:'+token);
    return 'Published assignment #'+result.id+'.';
  }
  async function summarize(actor,cls) {
    const board = domain.board(actor,cls.id);
    const counts = Object.fromEntries(['blocked','overdue','review','silent','unlinked'].map(k=>
      [k,board.attention.filter(row=>row.reason===k).length]));
    const copy = await model.summary(counts,board.recent.slice(0,6).map(e=>e.kind));
    const risks = Object.entries(counts).filter(([,n])=>n).map(([k,n])=>n+' '+({review:'to review',unlinked:'unlinked'}[k]||k)).join(' · ');
    const activity = board.recent.slice(0,3).map(e=>e.kind.replaceAll('_',' ')).join(', ');
    return [cls.name+' · Class pulse',risks || 'Nobody needs attention right now.',
      copy,activity && 'Recent: '+activity].filter(Boolean).join('\n');
  }
  async function action(update,tg,key) {
    const callback = update.callback_query;
    const m = update.message;
    const text = m?.text?.trim() || '';
    const [command, ...rest] = text.split(/\s+/);
    const args = rest.join(' ');
    let actor = domain.actorByTelegram(tg);
    if (['/start','/link'].includes(command) && args) {
      const result = domain.link(tg,args,key);
      return {text:`You are linked to ${result.className} as ${result.role}.`,markup:miniapp};
    }
    if (command==='/whoami') return {text:'Your Telegram ID is '+tg+'. Share it only with your school setup lead.'};
    if (!actor) return {text:'This account is not linked. Use /link followed by the invite from your teacher.'};
    if (callback) {
      const [mode,id] = String(callback.data).split(':');
      if (mode === 'publish') return {text:confirmDraft(actor,id,key)};
      if (mode === 'use' || mode === 'ack') {
        const row = domain.workFor(actor,id,'student');
        check(!row.cancelled,409,'This assignment was cancelled.');
        if (mode === 'ack') domain.progress(actor,row.id,'acknowledged',null,key);
        context(tg,'work_id',row.id);
        return {text:mode==='ack' ? 'Acknowledged · '+row.title : 'Selected · '+row.title};
      }
      throw new Problem(400,'This button is unavailable. Use /help.');
    }
    if (command === '/start' || command === '/help' || command === '/app') {
      return {text:command==='/app' ? 'Open your classroom.' :
        'Open the classroom to review your work. Teachers: /class, /assign, /pulse, /remind. Students: /work, /use, /ack, /helpwork, /submit.',
      markup:miniapp};
    }
    if (command === '/class') {
      if (!args) return {text:domain.classesFor(actor).map(c=>c.name+' (#'+c.id+')').join('\n') || 'You have no teaching classes.'};
      const cls = selectedClass(actor,args);
      context(tg,'class_id',cls.id);
      return {text:'Selected class · '+cls.name};
    }
    if (command === '/assign') {
      const cls = selectedClass(actor);
      const raw = textValue(args,1800,'the work and deadline after /assign');
      const proposal = await model.assignment(raw);
      if (proposal.question) return {text:proposal.question,markup:miniapp};
      const token = createHash('sha256').update(key).digest('base64url').slice(0,21);
      run('INSERT OR IGNORE INTO bot_meta(key,value) VALUES (?,?)',draftKey(token),
        JSON.stringify({actor:actor.id,classId:cls.id,proposal,expires:now()+3600000}));
      return {text:`Draft · ${cls.name} · whole class\n${proposal.title}\nDue ${formatDue(proposal.due)}\n\n${proposal.instructions}`,
        markup:{inline_keyboard:[[{text:'Publish to '+cls.name,callback_data:'publish:'+token}]]}};
    }
    if (command === '/pulse') return {text:await summarize(actor,selectedClass(actor,args||undefined)),markup:miniapp};
    if (command === '/remind') {
      const {queued,quiet} = await worker.manual(actor,selectedClass(actor,args||undefined).id);
      return {text:`Queued ${queued} reminder${queued===1?'':'s'}.${quiet?' Delivery resumes at 7:00 am IST.':''}`};
    }
    if (command === '/work') {
      const rows = domain.studentWork(actor).filter(r=>!r.cancelled).slice(0,12);
      return {text:rows.map(r=>`#${r.id} · ${r.title} · ${r.status.replaceAll('_',' ')}\nDue ${formatDue(r.due)}`).join('\n\n')
        || 'There is no assigned work yet.',markup:miniapp};
    }
    if (command === '/use') {
      const row = selectedWork(actor,textValue(args,12,'an assignment number'));
      check(!row.cancelled,409,'This assignment was cancelled.');
      context(tg,'work_id',row.id);
      return {text:'Selected · '+row.title};
    }
    if (command === '/ack' || command === '/helpwork') {
      const row = selectedWork(actor,undefined,m?.reply_to_message);
      const status = command==='/ack'?'acknowledged':'blocked';
      domain.progress(actor,row.id,status,command==='/ack'?null:textValue(args,500,'the step that needs help'),key);
      return {text:status==='blocked'?'Your teacher can see where you need help.':'Acknowledged.'};
    }
    if (command === '/submit' || m?.photo || m?.document) {
      const row = selectedWork(actor,undefined,m?.reply_to_message,true);
      const file = m?.document || m?.photo?.at(-1);
      let attachment;
      if (file) {
        check(file.file_id && !(file.file_size>MAX_FILE),400,'That file is missing or exceeds 5 MB.');
        let bytes;
        try { bytes = await transport.file(file.file_id); }
        catch { throw new Problem(400,'Could not download that file. Please resend it.'); }
        attachment = await buildAttachment(bytes,file.file_name || 'homework.jpg');
      }
      const result = domain.submit(actor,row.id,attachment ? m.caption : args,attachment,key);
      context(tg,'work_id',row.id);
      const message = result.duplicate ? 'Your teacher already has this submission.' : 'Submitted · '+row.title;
      return {text:attachment?.note && !result.duplicate ? message+'\n'+attachment.note : message,markup:miniapp};
    }
    if (command.startsWith('/')) throw new Problem(400,'Unknown command. Use /help for the available actions.');
    if (!text) return {text:'Send a text update, image or PDF. Use /help for options.'};
    if (actor.roles.includes('teacher') && !domain.studentWork(actor).some(row=>!row.cancelled &&
      !['submitted','completed'].includes(row.status))) return {text:'Try /assign followed by the work and deadline, or /pulse.'};
    const row = selectedWork(actor,undefined,m?.reply_to_message);
    const proposal = await model.progress(textValue(text,1200,'a short progress update'));
    if (!proposal) return {text:'I couldn’t tell what changed. Use /ack, /helpwork, or choose a status in the classroom.',markup:miniapp};
    domain.progress(actor,row.id,proposal.status,proposal.note,key);
    return {text:proposal.status==='blocked'?'Your teacher can see where you need help.':'Progress saved · '+row.title};
  }
  async function handle(update) {
    const m = update.message || update.callback_query?.message;
    const sender = update.message?.from || update.callback_query?.from;
    if (!Number.isSafeInteger(update.update_id) || m?.chat?.type!=='private' || !Number.isSafeInteger(sender?.id)
      || sender.id!==m.chat.id) return;
    const tg = String(sender.id);
    const key = 'telegram:'+update.update_id;
    if (get('SELECT 1 FROM operations WHERE key=?',key+':done')) return;
    let result;
    try { result = await action(update,tg,key); }
    catch (error) {
      if (!(error instanceof Problem)) throw error;
      result = {text:error.message};
    }
    domain.once(key+':done',()=>{
      domain.queue({key:key+':reply',chat:tg,text:result.text,markup:result.markup,kind:'reply'});
      return {ok:true};
    });
    if (update.callback_query) await transport.answer(update.callback_query.id).catch(()=>{});
    void worker.deliver().catch(()=>domain.emit('outbox_worker_failure'));
  }
  function accept(update) {
    const job = serial.then(()=>handle(update));
    serial = job.catch(()=>{});
    return job;
  }
  async function poll(signal) {
    let offset = Number(get("SELECT value FROM bot_meta WHERE key='poll_offset'")?.value || 0);
    while (!signal.aborted) {
      try {
        const updates = await transport.call('getUpdates',{offset,timeout:20,allowed_updates:['message','callback_query']},26000);
        for (const update of updates) {
          if (signal.aborted) return;
          await accept(update);
          offset = update.update_id+1;
          run("INSERT INTO bot_meta VALUES ('poll_offset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(offset));
        }
      } catch {
        domain.emit('telegram_poll_failure');
        await new Promise(resolve=>setTimeout(resolve,4000));
      }
    }
  }
  return {accept,poll,summarize};
}
