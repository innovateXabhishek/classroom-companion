import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openStore } from './store.mjs';
import { createDomain } from './domain.mjs';
import { Problem, check, textValue } from './errors.mjs';
import { equalSecret, telegramIdentity } from './auth.mjs';
import { languageAdapter } from './language.mjs';
import { reminderWorker } from './reminders.mjs';
import { createBot, telegramTransport } from './telegram.mjs';
import { buildAttachment, MAX_FILE } from './photos.mjs';
import { localInput } from './time.mjs';
import { demoAccounts, demoNames } from './seed.mjs';

const files = new Map([
  ['/',['index.html','text/html; charset=utf-8']], ['/app.css',['app.css','text/css; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']], ['/chat',['chat.html','text/html; charset=utf-8']],
  ['/chat.js',['chat.js','text/javascript; charset=utf-8']]
]);
const has = (object, key)=>Object.hasOwn(object,key);
const classPath = /^\/classes\/(\d+)(?:\/(proposal|assignments|invites|reminders|pulse|teachers))?$/;
const workPath = /^\/work\/(\d+)(?:\/(progress|interpret|submit|feedback))?$/;
const assignmentPath = /^\/assignments\/(\d+)$/;
const filePath = /^\/attachments\/(\d+)$/;
const MAX_JSON = Math.ceil(MAX_FILE*4/3)+12000;
const attachmentsCsp = "default-src 'none'; sandbox";

function response(res,status,payload) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(payload));
}
async function jsonBody(req,max = 24000) {
  check(req.headers['content-type']?.split(';')[0]==='application/json',415,'Send JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) {
      req.resume();
      throw new Problem(413,'Request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (result && typeof result==='object' && !Array.isArray(result)) return result;
  } catch {}
  throw new Problem(400,'Send a valid JSON object.');
}
function mutationKey(store,req,actor,route,body) {
  const id = req.headers['idempotency-key'];
  check(typeof id==='string' && /^[a-zA-Z0-9_-]{16,96}$/.test(id),400,'An idempotency key is required.');
  const checksum = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const key = `web:${actor}:${route}:${id}`;
  const recorded = store.get('SELECT fingerprint FROM request_keys WHERE key=?',key);
  check(!recorded || recorded.fingerprint===checksum,409,'This request key already belongs to a different action.');
  if (!recorded) store.run('INSERT OR IGNORE INTO request_keys VALUES (?,?)',key,checksum);
  return key;
}

export function createApplication({env = process.env, store = openStore(env.DB_PATH || './data/classroom.sqlite'),
  clock, completion, transport = env.TELEGRAM_BOT_TOKEN ? telegramTransport(env.TELEGRAM_BOT_TOKEN) : null,
  log, demo = null} = {}) {
  const appUrl = env.APP_URL || '';
  check(!appUrl || (appUrl.startsWith('https://') && new URL(appUrl).origin===appUrl),500,
    'APP_URL must be a public HTTPS origin without a trailing slash.');
  const domain = createDomain(store,{clock,appUrl,log});
  const model = languageAdapter(domain,{env,completion});
  const bridge = transport || {send:()=>{throw Error('telegram_not_configured');}};
  const worker = reminderWorker(domain,model,bridge);
  const bot = createBot(domain,model,bridge,worker,{appUrl});
  const stop = new AbortController();
  let heartbeat;
  const pendingJobs = new Set();
  function track(promise) {
    pendingJobs.add(promise);
    promise.finally(()=>pendingJobs.delete(promise)).catch(()=>{});
    return promise;
  }
  function outbox() {
    void track(worker.deliver()).catch(()=>domain.emit('outbox_worker_failure'));
  }
  function identify(req) {
    const role = req.headers['x-demo-account'];
    if (demo && role && has(demoAccounts,role)) return demoAccounts[role];
    return telegramIdentity(req.headers['x-telegram-init-data'],env.TELEGRAM_BOT_TOKEN,domain.now());
  }
  function resolveDue(body) {
    if (Number.isSafeInteger(body.due)) return body.due;
    return localInput(body.deadlineLocal,domain.now());
  }
  async function dispatch(req,url) {
    const method = req.method;
    const path = url.pathname.slice(4);
    if (demo && path==='/demo/config' && method==='GET') {
      return {accounts:demoNames,invite:demo.invite(),now:domain.now()};
    }
    if (demo && path==='/demo/messages' && method==='GET') {
      return demo.messages(identify(req));
    }
    if (demo && path==='/demo/chat' && method==='POST') {
      const id = Number(identify(req));
      const body = await jsonBody(req);
      const message = {chat:{id,type:'private'},from:{id},text:body.text};
      const update_id = demo.nextUpdate();
      const update = body.callback ? {update_id,callback_query:{id:String(update_id),from:{id},message,data:body.callback}}
        : {update_id,message};
      await track(bot.accept(update));
      await track(worker.deliver());
      return demo.messages(String(id));
    }
    const telegramId = identify(req);
    if (path==='/link' && method==='POST') {
      const body = await jsonBody(req);
      const result = domain.link(telegramId,body.code,mutationKey(store,req,telegramId,path,body));
      outbox();
      return result;
    }
    const actor = domain.actorByTelegram(telegramId);
    if (path==='/session' && method==='GET') {
      if (!actor) return {linked:false,now:domain.now(),bot:env.TELEGRAM_BOT_USERNAME || ''};
      const school = store.get('SELECT name FROM schools WHERE id=?',actor.school_id);
      const classes = domain.classesFor(actor);
      const student = Boolean(store.get("SELECT 1 FROM members WHERE person_id=? AND role='student'",actor.id));
      const coordinator = actor.roles.includes('coordinator');
      return {linked:true,name:actor.name,school:school.name,classes,student,coordinator,teacher:actor.roles.includes('teacher'),
        now:domain.now(),bot:env.TELEGRAM_BOT_USERNAME || ''};
    }
    check(actor,403,'Link your Telegram account with the invite from your school.');
    if (path==='/student' && method==='GET') return domain.studentWork(actor);
    if (path==='/operations' && method==='GET') return {classes:domain.operations(actor),teachers:domain.teachers(actor)};
    if (path==='/classes' && method==='POST') {
      const body = await jsonBody(req);
      return domain.createClass(actor,body,mutationKey(store,req,actor.id,path,body));
    }
    const classMatch = path.match(classPath);
    if (classMatch) {
      const [,id,action] = classMatch;
      if (!action && method==='GET') return domain.board(actor,id);
      if (action==='pulse' && method==='GET') return {text:await bot.summarize(actor,domain.classroom(actor,id))};
      if (method==='POST') {
        const body = await jsonBody(req);
        const key = mutationKey(store,req,actor.id,path,body);
        if (action==='teachers') return domain.assignTeacher(actor,id,body.teacherId,key);
        if (action==='invites') return domain.invite(actor,id,body,key);
        domain.classroom(actor,id);
        if (action==='proposal') return model.assignment(textValue(body.text,1800,'the work and deadline'));
        if (action==='reminders') return track(worker.manual(actor,id));
        if (action==='assignments') {
          const result = domain.publish(actor,id,{...body,due:resolveDue(body)},key);
          outbox();
          return result;
        }
      }
    }
    const assignmentMatch = path.match(assignmentPath);
    if (assignmentMatch && method==='PATCH') {
      const body = await jsonBody(req);
      const due = body.due !== undefined || body.deadlineLocal ? resolveDue(body) : undefined;
      check(due!==null,400,'Enter a valid future deadline in IST.');
      const result = domain.revise(actor,assignmentMatch[1],{...body,due},mutationKey(store,req,actor.id,path,body));
      outbox();
      return result;
    }
    const workMatch = path.match(workPath);
    if (workMatch) {
      const [,id,action] = workMatch;
      if (!action && method==='GET') return domain.workDetail(actor,id,url.searchParams.get('as'));
      if (method==='POST') {
        const body = await jsonBody(req,action==='submit'?MAX_JSON:24000);
        const key = mutationKey(store,req,actor.id,path,body);
        if (action==='feedback') {
          const result = domain.review(actor,id,body,key);
          outbox();
          return result;
        }
        domain.workFor(actor,id,'student');
        if (action==='progress') return domain.progress(actor,id,body.status,body.note,key);
        if (action==='interpret') {
          const original = textValue(body.text,1200,'a progress update');
          const result = await model.progress(original);
          return result || {question:'Choose a status below and add an optional note.'};
        }
        if (action==='submit') {
          let attachment;
          if (body.file !== undefined) {
            check(typeof body.file?.data==='string' && /^[a-zA-Z0-9+/]+={0,2}$/.test(body.file.data),400,'Select a valid file.');
            attachment = await buildAttachment(Buffer.from(body.file.data,'base64'),body.file.name);
          }
          return domain.submit(actor,id,body.body,attachment,key);
        }
      }
    }
    const fileMatch = path.match(filePath);
    if (fileMatch && method==='GET') {
      return {file:domain.attachment(actor,fileMatch[1],url.searchParams.get('as'),url.searchParams.get('preview')==='1'),
        preview:url.searchParams.get('preview')==='1'};
    }
    throw new Problem(404,'That route does not exist.');
  }

  const server = createServer({requestTimeout:45000,headersTimeout:12000},async (req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; base-uri 'none'; form-action 'self'; object-src 'none'");
    try {
      if (demo) check(/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || ''),403,'The demo is loopback-only.');
      const url = new URL(req.url,'http://app.local');
      if (req.method==='GET' && url.pathname==='/healthz') {
        store.get('SELECT 1');
        return response(res,200,{ok:true,mode:demo?'local_demo':'telegram'});
      }
      if (url.pathname==='/telegram/webhook' && req.method==='POST') {
        check(!demo && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET &&
          equalSecret(req.headers['x-telegram-bot-api-secret-token'],env.TELEGRAM_WEBHOOK_SECRET),403,'Invalid webhook.');
        await track(bot.accept(await jsonBody(req,500000)));
        return response(res,200,{ok:true});
      }
      if (url.pathname.startsWith('/api/')) {
        const result = await dispatch(req,url);
        if (result?.file) {
          res.writeHead(200,{'Content-Type':result.file.mime,'Cache-Control':'private, no-store',
            'Content-Security-Policy':attachmentsCsp,'Content-Disposition':result.preview?'inline':
            "attachment; filename*=UTF-8''"+encodeURIComponent(result.file.name).replaceAll("'",'%27')});
          return res.end(result.file.bytes);
        }
        return response(res,200,result);
      }
      const asset = files.get(url.pathname);
      if (req.method==='GET' && asset && (demo || !url.pathname.startsWith('/chat'))) {
        const [file,mime] = asset;
        res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-cache'});
        return res.end(readFileSync(new URL('../public/'+file,import.meta.url)));
      }
      return response(res,404,{error:'Page not found.'});
    } catch (error) {
      if (!(error instanceof Problem)) domain.emit('request_failure',{method:req.method});
      if (!res.headersSent) response(res,error instanceof Problem ? error.status : 500,{
        error:error instanceof Problem ? error.message : 'Something went wrong. Please try again.'
      });
    }
  });
  function start(port,host,{background = true,poll = true} = {}) {
    check(!demo || host==='127.0.0.1',500,'The demo must bind to loopback.');
    const tick = ()=>void track(worker.tick()).catch(()=>domain.emit('reminder_worker_failure'));
    return new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(port,host,()=>{
        server.off('error',reject);
        if (background) {heartbeat = setInterval(tick,60000); tick();}
        if (poll && !demo && env.TELEGRAM_BOT_TOKEN && !env.TELEGRAM_WEBHOOK_SECRET)
          void bot.poll(stop.signal).catch(()=>domain.emit('telegram_poll_failure'));
        resolve(server.address());
      });
    });
  }
  async function close() {
    stop.abort();
    clearInterval(heartbeat);
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    await Promise.allSettled([...pendingJobs]);
    store.db.close();
  }
  return {domain,model,worker,bot,server,start,close};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const app = createApplication();
  const address = await app.start(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1');
  console.log('Classroom Companion listening on '+address.address+':'+address.port);
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void app.close().then(()=>process.exit(0)));
}
