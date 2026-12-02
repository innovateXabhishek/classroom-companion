import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac,randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { openStore } from '../src/store.mjs';
import { createDomain } from '../src/domain.mjs';
import { seedPilot,demoAccounts } from '../src/seed.mjs';
import { languageAdapter } from '../src/language.mjs';
import { reminderWorker } from '../src/reminders.mjs';
import { createApplication } from '../src/server.mjs';
import { telegramIdentity } from '../src/auth.mjs';
import { buildAttachment } from '../src/photos.mjs';
import { formatDue,HOUR,quietUntil,parseDeadline } from '../src/time.mjs';
import { demoCompletion } from '../scripts/demo-model.mjs';

const base = Date.parse('2026-12-02T05:30:00Z');
const token = 'test-only-telegram-token';
const key = ()=>randomUUID();
function sign(id,when=base) {
  const fields = new URLSearchParams({auth_date:String(Math.floor(when/1000)),query_id:'test',
    user:JSON.stringify({id:Number(id),first_name:'Test User'})});
  const secret = createHmac('sha256','WebAppData').update(token).digest();
  fields.set('hash',createHmac('sha256',secret)
    .update([...fields].map(([k,v])=>k+'='+v).sort().join('\n')).digest('hex'));
  return fields.toString();
}
function fixture(t,{path=':memory:',start=base}={}) {
  let current=start;
  const logs=[];
  const messages=[];
  const store=openStore(path);
  let fail=false;
  const transport={
    async send(chat,text,markup) { if (fail) throw Error('unavailable'); messages.push({chat,text,markup}); },
    async answer(){}
  };
  const app=createApplication({store,clock:()=>current,completion:demoCompletion,env:{TELEGRAM_BOT_TOKEN:token},transport,
    log:raw=>logs.push(JSON.parse(raw))});
  const {domain}=app;
  const seed=seedPilot(domain,demoAccounts,{demo:true});
  t.after(async()=>{await app.close();});
  const actor=kind=>domain.actorByTelegram(demoAccounts[kind]);
  const teacher=actor('teacher');
  const create=(due=current+22*HOUR)=>domain.publish(teacher,seed.first,{title:'Exercise 4.2',
    instructions:'Complete questions 1 to 8.',due},key()).id;
  return {app,domain,store,seed,actor,teacher,create,logs,messages,transport,
    time:()=>current,jump:ms=>current+=ms,fail:v=>fail=v};
}
const text = 'Do exercise 4.2 q1 to q8 by tomorrow evening. Those who did the extra sheet can skip q8.';
const idFor = (f,kind)=>f.domain.studentWork(f.actor(kind))[0].id;
const link = f=>f.domain.link(demoAccounts.kabir,f.seed.invite.code,key());
function botUpdate(id,account,text,callback) {
  const user = {id:Number(demoAccounts[account])};
  const message={from:user,chat:{id:user.id,type:'private'},text};
  return callback?{update_id:id,callback_query:{id:String(id),from:user,message,data:callback}}:
    {update_id:id,message};
}

test('relative deadlines use the class clock and quiet hours cover the full overnight window',()=>{
  assert.match(formatDue(parseDeadline('tomorrow evening',base)),/3 Dec.*6:00 pm IST/i);
  assert.match(formatDue(parseDeadline('next Friday',base)),/11 Dec.*6:00 pm IST/i);
  assert.equal(parseDeadline('next Friday or Saturday',base),null);
  assert.equal(quietUntil(Date.parse('2026-12-02T15:30:00Z')),Date.parse('2026-12-03T01:30:00Z'));
  assert.equal(quietUntil(Date.parse('2026-12-03T01:30:00Z')),Date.parse('2026-12-03T01:30:00Z'));
});
test('Telegram requires a correct signature, one copy of each field, and fresh initData',()=>{
  const raw=sign(demoAccounts.teacher);
  assert.equal(telegramIdentity(raw,token,base),demoAccounts.teacher);
  assert.throws(()=>telegramIdentity(raw.replace('Test+User','Mallory'),token,base),/Invalid Telegram session/);
  assert.throws(()=>telegramIdentity(raw+'&auth_date=7',token,base),/Invalid Telegram session/);
  assert.throws(()=>telegramIdentity(raw,token,base+13*HOUR),/refresh your session/);
});
test('end-to-end interview case including Telegram retries and student feedback',async t=>{
  const f=fixture(t);
  let id=1;
  const send=async (actor,message,callback)=>{
    await f.app.bot.accept(botUpdate(id++,actor,message,callback));
    await f.app.worker.deliver();
  };
  await send('kabir','hi');
  assert.match(f.messages.at(-1).text,/not linked/);
  await send('teacher','/assign '+text);
  const draft=f.messages.at(-1);
  assert.match(draft.text,/3 Dec.*6:00 pm IST/i);
  const confirm = draft.markup.inline_keyboard[0][0].callback_data;
  await send('teacher','',confirm);
  await send('teacher','',confirm);
  assert.equal(f.store.get('SELECT count(*) n FROM assignments').n,1);
  const a=f.domain.board(f.teacher,f.seed.first).assignments[0];
  f.domain.revise(f.teacher,a.id,{version:1,due:base+22*HOUR},key());
  await send('kabir','/link '+f.seed.invite.code);
  assert.ok(f.messages.some(x=>x.chat===demoAccounts.kabir && x.text.includes('Assignment updated')));
  await send('aanaya','I finished questions one through four.');
  assert.equal(f.domain.studentWork(f.actor('aanaya'))[0].status,'in_progress');
  await send('aanaya',"I'm stuck on question 5. I don't understand which formula to use.");
  const rows=f.domain.board(f.teacher,f.seed.first).attention;
  assert.deepEqual(rows.map(r=>r.reason),['blocked','silent']);
  await send('teacher','/remind');
  assert.ok(f.messages.some(x=>x.chat===demoAccounts.aanaya && x.text.includes('step is holding you up')));
  assert.ok(f.messages.some(x=>x.chat===demoAccounts.kabir && x.text.includes('Please acknowledge')));
  await send('teacher','/remind');
  assert.equal(f.logs.filter(x=>x.event==='reminder_sent').length,2);
  await send('aanaya','/submit Questions one through eight are in my notebook.');
  await send('aanaya','/submit Questions one through eight are in my notebook.');
  assert.equal(f.store.get('SELECT count(*) n FROM submissions').n,1);
  const workId=idFor(f,'aanaya');
  const before=f.domain.workDetail(f.teacher,workId,'teacher');
  f.domain.review(f.teacher,workId,{body:'Correct setup. Add units to your final answer.',
    verdict:'completed',submissionId:before.submissions[0].id},key());
  await f.app.worker.deliver();
  assert.match(f.messages.at(-1).text,/Add units/);
  assert.equal(f.domain.workDetail(f.actor('aanaya'),workId,'student').status,'completed');
  assert.equal(f.domain.workDetail(f.actor('aanaya'),workId,'student').feedback.length,1);
  assert.throws(()=>f.domain.workDetail(f.actor('kabir'),workId,'student'),/outside your classroom access/);
  assert.throws(()=>f.domain.board(f.actor('outsider'),f.seed.first),/outside your classroom access/);
  assert.ok(['assignment_created','reminder_sent','submission_received','feedback_sent']
    .every(name=>f.logs.some(entry=>entry.event===name)));
});
test('same Telegram delivery records an update and reply only once',async t=>{
  const f=fixture(t);
  f.create();
  const update=botUpdate(71,'aanaya','I finished questions one through four.');
  await Promise.all([f.app.bot.accept(update),f.app.bot.accept(update)]);
  await f.app.worker.deliver();
  assert.equal(f.store.get("SELECT count(*) n FROM events WHERE kind='in_progress'").n,1);
  assert.equal(f.messages.filter(m=>m.text.startsWith('Progress saved')).length,1);
});
test('invite reissue, reuse, expiry and attempts from an already linked account',t=>{
  const f=fixture(t);
  assert.throws(()=>f.domain.invite(f.teacher,f.seed.second,{name:'Other'},key()),/outside your classroom access/);
  const reissued=f.domain.invite(f.teacher,f.seed.first,{personId:f.seed.invite.personId},key());
  assert.throws(()=>link(f),/invalid, expired or already used/);
  assert.throws(()=>f.domain.link(demoAccounts.aanaya,reissued.code,key()),/already linked/);
  f.domain.link(demoAccounts.kabir,reissued.code,key());
  assert.throws(()=>f.domain.link('81099',reissued.code,key()),/invalid, expired or already used/);
  const exp=f.domain.invite(f.teacher,f.seed.first,{name:'New student'},key());
  f.jump(73*HOUR);
  assert.throws(()=>f.domain.link('81100',exp.code,key()),/invalid, expired or already used/);
});
test('coordinator oversight is scoped and granting a class supports dual roles',t=>{
  const f=fixture(t);
  const coordinator=f.actor('coordinator');
  assert.equal(f.domain.operations(coordinator).length,2);
  assert.throws(()=>f.domain.board(coordinator,f.seed.first),/outside your classroom access/);
  const newClass=f.domain.createClass(coordinator,{name:'8C',grade:'Grade 8'},key());
  f.domain.assignTeacher(coordinator,newClass.id,f.teacher.id,key());
  assert.equal(f.domain.board(f.teacher,newClass.id).classroom.name,'8C');
  assert.throws(()=>f.domain.assignTeacher(coordinator,f.seed.other,f.teacher.id,key()),/outside your classroom access/);
  f.store.run("INSERT INTO school_roles VALUES (?,'teacher')",coordinator.id);
  const both=f.actor('coordinator');
  assert.deepEqual(both.roles,['coordinator','teacher']);
  assert.throws(()=>f.domain.board(both,f.seed.first),/outside your classroom access/);
});
test('dedupe keys, group targeting, stale versions and cancellation',async t=>{
  const f=fixture(t);
  const input={title:'Short quiz',instructions:'Solve the first question.',due:base+HOUR,studentIds:[f.seed.student]};
  const operation=key();
  const first=f.domain.publish(f.teacher,f.seed.first,input,operation);
  assert.deepEqual(f.domain.publish(f.teacher,f.seed.first,input,operation),first);
  assert.equal(f.domain.board(f.teacher,f.seed.first).work.length,1);
  f.domain.revise(f.teacher,first.id,{version:1,due:base+3*HOUR},key());
  assert.throws(()=>f.domain.revise(f.teacher,first.id,{version:1,cancel:true},key()),/changed/);
  f.domain.revise(f.teacher,first.id,{version:2,cancel:true},key());
  await f.app.worker.deliver();
  assert.equal(f.messages.filter(m=>m.text.startsWith('Assignment cancelled')).length,1);
  assert.equal(f.messages.filter(m=>m.text.startsWith('New assignment')).length,0);
});
test('quiet hours, next-morning delivery and restart are driven by persisted state',async()=>{
  const path=mkdtempSync(join(tmpdir(),'classroom-'));
  const db=join(path,'pilot.sqlite');
  const logs=[];
  const sent=[];
  let when=Date.parse('2026-12-02T16:30:00Z');
  let store=openStore(db);
  let domain=createDomain(store,{clock:()=>when,log:value=>logs.push(JSON.parse(value))});
  const seed=seedPilot(domain,demoAccounts,{demo:true});
  const teacher=domain.actorByTelegram(demoAccounts.teacher);
  domain.publish(teacher,seed.first,{title:'Starter',instructions:'Write your answer.',due:when+23*HOUR},key());
  let worker=reminderWorker(domain,languageAdapter(domain,{completion:demoCompletion}),{async send(...args){sent.push(args);}});
  await worker.tick();
  assert.equal(sent.length,0);
  assert.ok(store.get('SELECT count(*) n FROM outbox WHERE sent_at IS NULL').n>=2);
  store.db.close();
  store=openStore(db);
  try {
    when=Date.parse('2026-12-03T01:30:00Z');
    domain=createDomain(store,{clock:()=>when,log:value=>logs.push(JSON.parse(value))});
    worker=reminderWorker(domain,languageAdapter(domain,{completion:demoCompletion}),{async send(...args){sent.push(args);}});
    await worker.tick();
    assert.equal(domain.board(domain.actorByTelegram(demoAccounts.teacher),seed.first).work.length,2);
    assert.equal(sent.length,2);
    await worker.tick();
    assert.equal(sent.length,2);
  } finally {store.db.close();rmSync(path,{recursive:true,force:true});}
});
test('failed Telegram delivery is retried and stale pending reminders are dropped',async t=>{
  const f=fixture(t);
  f.create();
  f.fail(true);
  await f.app.worker.schedule();
  await f.app.worker.deliver();
  assert.equal(f.messages.length,0);
  assert.ok(f.logs.some(row=>row.event==='telegram_delivery_failure'));
  const work=idFor(f,'aanaya');
  f.domain.submit(f.actor('aanaya'),work,'My answer',null,key());
  f.fail(false);
  f.jump(31_000);
  await f.app.worker.deliver();
  assert.equal(f.messages.filter(x=>x.text.includes('Please acknowledge')).length,0);
  assert.equal(f.store.get("SELECT count(*) n FROM outbox WHERE kind='reminder' AND dropped_at IS NOT NULL").n,1);
});
test('model uncertainty and failures cannot write progress or invent a valid deadline',async t=>{
  const f=fixture(t);
  f.create();
  const invalid=languageAdapter(f.domain,{completion:async()=>({confidence:1,deadline:'next Friday',status:'completed',
    title:'Test',instructions:'Do something else.'})});
  assert.ok((await invalid.assignment('Homework soon')).question);
  assert.equal(await invalid.progress('done'),null);
  const offline=languageAdapter(f.domain,{completion:async()=>{throw Error('simulated outage');}});
  assert.ok((await offline.assignment(text)).question);
  assert.equal(await offline.reminder('blocked'),'');
  assert.ok(f.logs.some(x=>x.event==='model_failure'));
  assert.equal(f.domain.studentWork(f.actor('aanaya'))[0].status,'assigned');
});
test('photo quality is advisory, repeated file bytes dedupe, and previews enforce access',async t=>{
  const f=fixture(t);
  f.create();
  link(f);
  const bytes=await sharp({create:{width:600,height:600,channels:3,background:'#202020'}}).jpeg().toBuffer();
  const photo=await buildAttachment(bytes,'page 1.jpg');
  assert.ok(photo.preview.length>20);
  assert.match(photo.note,/Dark photo/);
  const work=idFor(f,'aanaya');
  const saved=f.domain.submit(f.actor('aanaya'),work,'First page',photo,key());
  assert.equal(f.domain.submit(f.actor('aanaya'),work,'First page again',photo,key()).duplicate,true);
  assert.equal(f.domain.attachment(f.teacher,saved.id,'teacher',true).mime,'image/jpeg');
  assert.throws(()=>f.domain.attachment(f.actor('kabir'),saved.id,'student',true),/outside your classroom access/);
  await assert.rejects(buildAttachment(Buffer.from('nonsense'),'bad.jpg'),/Could not read/);
});
test('HTTP transport requires signed initData, denies wrong scope and supports idempotent UI writes',async t=>{
  const f=fixture(t);
  const address=await f.app.start(0,'127.0.0.1',{background:false,poll:false});
  const origin='http://127.0.0.1:'+address.port;
  const request=(route,account,body,id=key())=>fetch(origin+'/api'+route,{method:body?'POST':'GET',
    headers:{'Content-Type':'application/json','Idempotency-Key':id,
      ...(account?{'X-Telegram-Init-Data':sign(demoAccounts[account])}:{'X-Demo-Account':'teacher'})},
    body:body?JSON.stringify(body):undefined});
  assert.equal((await request('/session')).status,401);
  assert.equal((await request('/classes/'+f.seed.second,'teacher')).status,403);
  assert.equal((await request('/classes/'+f.seed.first,'outsider')).status,403);
  const proposal=await (await request('/classes/'+f.seed.first+'/proposal','teacher',{text})).json();
  assert.equal(proposal.title,'Exercise 4.2');
  const idem=key();
  const a=await (await request('/classes/'+f.seed.first+'/assignments','teacher',proposal,idem)).json();
  const b=await (await request('/classes/'+f.seed.first+'/assignments','teacher',proposal,idem)).json();
  assert.deepEqual(a,b);
  assert.equal((await request('/classes/'+f.seed.first+'/assignments','teacher',{...proposal,title:'Changed'},idem)).status,409);
  assert.equal((await request('/demo/config','teacher')).status,404);
});

test('model provider wire contract handles JSON output, upstream errors, and role-limited input',async t=>{
  const f=fixture(t);
  const calls=[];
  const provider=createServer(async (req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks));
    const input=JSON.parse(data.messages[1].content);
    calls.push({path:req.url,data,input});
    if (input.text==='Provider error') {
      res.writeHead(503,{'Content-Type':'application/json'});
      return res.end('{}');
    }
    const content=input.text ? {status:'blocked',note:'Needs the formula.',confidence:.9} : {text:'Ask for the exact step.'};
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(content)}}]}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>provider.close(resolve)));
  const model=languageAdapter(f.domain,{env:{MODEL_BASE_URL:'http://127.0.0.1:'+provider.address().port+'/v1',
    MODEL_NAME:'contract-test',MODEL_ALLOW_NO_KEY:'1'}});
  assert.equal((await model.progress('I cannot figure out the formula.')).status,'blocked');
  assert.equal(await model.reminder('blocked'),'Ask for the exact step.');
  assert.equal(await model.progress('Provider error'),null);
  assert.equal(calls[0].path,'/v1/chat/completions');
  assert.deepEqual(calls[0].data.response_format,{type:'json_object'});
  assert.deepEqual(calls[1].input,{reason:'blocked'});
  assert.ok(f.logs.some(x=>x.event==='model_failure'&&x.reason==='provider_503'));
});
test('photo submissions flow through the bot adapter and missing files are recoverable',async t=>{
  const f=fixture(t);
  f.create();
  const photo=await sharp({create:{width:620,height:620,channels:3,background:'#f5f3ed'}}).jpeg().toBuffer();
  f.transport.file=async id=>{
    if (id==='broken') throw Error('not found');
    return photo;
  };
  const construct=(id,fileId)=>{
    const update=botUpdate(id,'aanaya','');
    update.message.photo=[{file_id:fileId,file_size:photo.length}];
    update.message.caption='I wrote out the steps.';
    return update;
  };
  await f.app.bot.accept(construct(90,'broken'));
  await f.app.worker.deliver();
  assert.match(f.messages.at(-1).text,/resend it/);
  await f.app.bot.accept(construct(91,'photo-identifier'));
  await f.app.bot.accept(construct(91,'photo-identifier'));
  await f.app.worker.deliver();
  const result=f.domain.workDetail(f.actor('aanaya'),idFor(f,'aanaya'),'student');
  assert.equal(result.status,'submitted');
  assert.equal(result.submissions.length,1);
  assert.equal(result.submissions[0].body,'I wrote out the steps.');
  assert.equal(result.submissions[0].has_preview,1);
});
