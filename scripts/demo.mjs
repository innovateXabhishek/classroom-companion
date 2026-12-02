import { createApplication } from '../src/server.mjs';
import { openStore } from '../src/store.mjs';
import { seedPilot,demoAccounts } from '../src/seed.mjs';
import { demoCompletion } from './demo-model.mjs';

const when = Date.parse('2026-12-02T05:30:00Z');
const inbox = new Map();
let sequence = 100;
let invite;
const app = createApplication({
  env:{},store:openStore(':memory:'),clock:()=>when,completion:demoCompletion,
  demo:{invite:()=>invite,messages:id=>inbox.get(id) || [],nextUpdate:()=>++sequence},
  transport:{
    async send(chat,text,markup) {
      const items = inbox.get(chat) || [];
      items.push({id:++sequence,text,markup,from:'bot'});
      inbox.set(chat,items);
    },
    async answer() {}
  }
});
const seed = seedPilot(app.domain,demoAccounts,{demo:true});
invite = seed.invite.code;
if (process.argv.includes('--showcase')) {
  const d = app.domain;
  const teacher = d.actorByTelegram(demoAccounts.teacher);
  d.link(demoAccounts.kabir,invite,'showcase:link');
  const a = d.publish(teacher,seed.first,{title:'Exercise 4.2',instructions:'Complete questions 1–8. Show how you chose the formula.',
    due:when+21*3_600_000},'showcase:assign');
  const b = d.publish(teacher,seed.first,{title:'Lab report',instructions:'Write up the experiment and include a table of your results.',
    due:when+72*3_600_000},'showcase:lab');
  const aanya = d.actorByTelegram(demoAccounts.aanaya);
  const work = d.studentWork(aanya).find(w=>w.assignment_id===a.id);
  d.progress(aanya,work.id,'blocked','Needs help choosing the formula for question 5.','showcase:blocked');
  const second = d.studentWork(aanya).find(w=>w.assignment_id===b.id);
  d.submit(aanya,second.id,'The water level fell by 2 cm. I recorded the readings at five-minute intervals.',null,'showcase:submit');
}
const address = await app.start(Number(process.env.DEMO_PORT || 3100),'127.0.0.1',{poll:false,background:false});
await app.worker.deliver();
console.log('Local walkthrough: http://127.0.0.1:'+address.port);
console.log('Telegram simulator: http://127.0.0.1:'+address.port+'/chat');
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void app.close().then(()=>process.exit(0)));
