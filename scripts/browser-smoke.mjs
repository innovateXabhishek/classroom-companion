import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync,writeFileSync } from 'node:fs';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import sharp from 'sharp';

const port = Number(process.env.SMOKE_PORT || 3199);
const url = 'http://127.0.0.1:'+port;
const output = process.env.CAPTURE_DIR;
const start = spawn(process.execPath,['scripts/demo.mjs'],{env:{...process.env,DEMO_PORT:String(port)},stdio:['ignore','pipe','pipe']});
start.stderr.on('data',chunk=>process.stderr.write(chunk));
let readyTimer;
await new Promise((resolve,reject)=>{
  start.stdout.on('data',chunk=>{
    if (chunk.toString().includes('Local walkthrough:')) {clearTimeout(readyTimer);resolve();}
  });
  start.on('error',reject);
  start.once('exit',code=>reject(Error('Demo closed before opening with code '+code)));
  readyTimer=setTimeout(()=>reject(Error('Demo did not open')),15000);
});
let browser;
try {
  if (output) mkdirSync(output,{recursive:true});
  browser = await chromium.launch({
    headless:true,executablePath:process.env.CHROMIUM_PATH || undefined,args:['--no-sandbox']
  });
  const context=await browser.newContext({viewport:{width:1370,height:850}});
  await context.route('https://telegram.org/**',r=>r.abort()); // Local simulator is deliberately offline.
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const captures=[];
  async function capture(name) {
    captures.push(name);
    if (output) await page.screenshot({path:output+'/'+name+'.png',animations:'disabled'});
  }
  const text=s=>page.getByText(s,{exact:false}).first();
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  const heading=name=>page.getByRole('heading',{name,exact:true}).first();
  const field=name=>page.getByLabel(name,{exact:true});
  const visible=target=>target.waitFor({state:'visible',timeout:7000});
  async function chat(message,expected) {
    await field('Message').fill(message);
    await button('Send').click();
    await visible(text(expected));
  }
  async function menu(name) {await field('Demo account').selectOption(name);}
  async function view(path) {await page.goto(url+path);}
  const assignment='Do exercise 4.2 q1 to q8 by tomorrow evening. Those who did the extra sheet can skip q8.';
  await view('/');
  await visible(heading('Attention queue'));
  await capture('01-teacher-start');
  await button('Roster').click();
  await visible(text('Invite pending'));
  await capture('02-roster');
  await view('/chat');
  await field('Message').fill('/assign '+assignment);
  await capture('03-compose');
  await button('Send').click();
  await visible(text('Draft · 8A'));
  await capture('04-draft');
  await button('Publish to 8A').click();
  await visible(text('Published assignment #1.'));
  await capture('05-publish');
  await view('/');
  await visible(heading('Attention queue'));
  await button('Assignments').click();
  await button('Edit assignment').click();
  await field('Deadline in IST').fill('2026-12-03T09:00');
  await capture('06-deadline-edit');
  await button('Save changes').click();
  await visible(text('9:00 am IST'));
  await capture('07-deadline-saved');
  await view('/chat');
  await menu('kabir');
  await chat('Hi, where is my homework?','This account is not linked.');
  await capture('08-unlinked');
  const config=await (await page.request.get(url+'/api/demo/config')).json();
  await chat('/link '+config.invite,'You are linked to 8A as student.');
  await visible(text('Assignment updated'));
  await capture('09-linked');
  await menu('aanaya');
  await chat('I finished questions one through four.','Progress saved · Exercise 4.2');
  await capture('10-progress');
  await chat("I'm stuck on question 5. I don't understand which formula to use.",'Your teacher can see where you need help.');
  await capture('11-blocked');
  await view('/');
  await visible(heading('My assignments'));
  await menu('teacher');
  await visible(heading('Attention queue'));
  await visible(text('No acknowledgement near the deadline'));
  await capture('12-attention');
  await button('Class pulse').click();
  await visible(text('Start with the students who have asked'));
  await capture('13-pulse');
  await button('Close').click();
  await button('Run reminders').click();
  await visible(text('2 reminders queued.'));
  await view('/chat');
  await menu('aanaya');
  await visible(text('which step is holding you up'));
  await capture('14-reminder-blocked');
  await menu('kabir');
  await visible(text('Please acknowledge the assignment'));
  await capture('15-reminder-silent');
  await view('/');
  await visible(heading('My assignments'));
  await menu('aanaya');
  await button('Open assignment').click();
  await field('Answer or note').fill('I used the distributive property and wrote out each step.');
  const grid=Buffer.alloc(720*740*3,244);
  for (let y=72;y<680;y+=48) {
    for(let row=0;row<2;row++) for(let x=64;x<630;x++) {
      const i=((y+row)*720+x)*3;
      if (x%65>9) grid.fill(72,i,i+3);
    }
  }
  const photo=await sharp(grid,{raw:{width:720,height:740,channels:3}}).jpeg().toBuffer();
  await field('Photo or PDF (optional)').setInputFiles({name:'exercise-4-2.jpg',mimeType:'image/jpeg',buffer:photo});
  await capture('16-submit-photo');
  await button('Send work').click();
  await visible(text('Work submitted.'));
  await menu('teacher');
  await button('Review work').click();
  await button('Show photo').click();
  await visible(page.getByRole('img',{name:'Submitted homework photo'}));
  await field('Feedback').fill('Your method is correct. Include units in the final answers.');
  await capture('17-review');
  await button('Send feedback').click();
  await visible(text('Feedback saved for Telegram delivery.'));
  await view('/chat');
  await menu('aanaya');
  await visible(text('Include units in the final answers.'));
  await capture('18-feedback-chat');
  await view('/');
  await button('Open assignment').click();
  await visible(heading('Feedback history'));
  await capture('19-feedback-app');
  await button('Close').click();
  await view('/chat');
  await menu('kabir');
  await chat('/use 1','That item is outside your classroom access.');
  await capture('20-access-denied');
  await view('/');
  await menu('coordinator');
  await visible(heading('School overview'));
  await capture('21-coordinator');
  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1,hasTouch:true});
  await mobile.route('https://telegram.org/**',r=>r.abort());
  const mobilePage=await mobile.newPage();
  await mobilePage.goto(url);
  await mobilePage.getByRole('heading',{name:'Attention queue'}).waitFor();
  assert.equal(await mobilePage.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
  await mobilePage.getByRole('button',{name:'New assignment'}).click();
  await mobilePage.getByRole('heading',{name:'New assignment'}).waitFor();
  assert.equal(await mobilePage.evaluate(()=>document.documentElement.scrollWidth > innerWidth),false);
  assert.deepEqual(errors,[]);
  if(output) writeFileSync(output+'/frames.json',JSON.stringify(captures));
  console.log('Browser smoke passed: chat draft, publish, correction, linking, progress, two reminders, photo, feedback, coordinator, denied access and mobile layout.');
} finally {
  if (browser) await browser.close();
  const done=once(start,'exit');
  start.kill();
  await done;
}
