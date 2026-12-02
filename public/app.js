const $ = s=>document.querySelector(s);
const escape = value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const initials = name=>name.split(' ').slice(0,2).map(word=>escape(word[0])).join('');
const zone = 'Asia/Kolkata';
const local = date=>new Date(date+19800000).toISOString().slice(0,16);
const time = date=>date ? new Intl.DateTimeFormat('en-IN',{timeZone:zone,weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}).format(date)+' IST' : '';
const reasons = {blocked:'Needs help',silent:'No reply',overdue:'Overdue',review:'To review',unlinked:'Invite pending'};
const states = {assigned:'Assigned',acknowledged:'Seen',in_progress:'In progress',blocked:'Needs help',submitted:'Submitted',
  needs_revision:'Revision requested',completed:'Completed',cancelled:'Cancelled',overdue:'Overdue'};
const events = {assignment_created:'published an assignment',assignment_updated:'updated an assignment',
  assignment_cancelled:'cancelled an assignment',in_progress:'reported progress',blocked:'asked for help',
  acknowledged:'acknowledged work',submission_received:'submitted work',feedback_saved:'sent feedback',reminder_sent:'Reminder sent'};
const demoNames = {};
let demo;
let session;
let board;
let role;
let classroom;
let tab = 'attention';
let noticeTimer;
let imageUrls = [];
const requestKeys = new WeakMap();
const telegram = window.Telegram?.WebApp;
const account = ()=>sessionStorage.getItem('classroom.demoAccount') || 'teacher';
const auth = ()=>demo ? {'X-Demo-Account':account()} : {'X-Telegram-Init-Data':telegram?.initData || ''};

async function api(path,body,method='POST',form) {
  const headers = {...auth()};
  const options = {method:body===undefined?'GET':method,headers,cache:'no-store'};
  if (body!==undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
    const key = method+' '+path+' '+options.body;
    const prior = form && requestKeys.get(form);
    const id = prior?.key===key ? prior.id : crypto.randomUUID();
    if (form) requestKeys.set(form,{key,id});
    headers['Idempotency-Key'] = id;
  }
  const result = await fetch('/api'+path,options);
  const data = await result.json();
  if (!result.ok) throw Error(data.error || 'Couldn’t open that item.');
  return data;
}
function button(text,action,classes='',id='') {
  return `<button type="button" class="btn ${classes}" data-action="${action}" data-id="${id}">${text}</button>`;
}
function tag(label,style) { return `<span class="tag ${style}">${label}</span>`; }
function status(row) {
  return row.cancelled ? 'cancelled' : row.due < session.now && ['assigned','acknowledged','in_progress','needs_revision'].includes(row.status)
    ? 'overdue' : row.status;
}
function toast(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(()=>$('#notice').hidden=true,4200);
}
function render(content,side='') {
  $('#layout').className = side ? '' : 'single';
  $('#layout .side')?.remove();
  if (side) $('#layout').insertAdjacentHTML('afterbegin',`<aside class="side" aria-label="Classroom navigation">${side}</aside>`);
  $('#content').innerHTML = content;
}
function drawHeader() {
  const name = session?.name || 'Welcome';
  $('#top').innerHTML = `<div class="topbar"><div class="top-inner"><div class="brand"><span class="mark" aria-hidden="true"></span>
    <div><strong>Classroom Companion</strong><small>${escape(session?.school || 'School assignments')}</small></div></div>
    <div class="identity"><span class="avatar" aria-hidden="true">${initials(name)}</span><small>${escape(name)}</small></div></div></div>`
    + (demo ? `<div class="demo-strip"><div class="demo-inner"><label>Demo account
    <select id="account" aria-label="Demo account">${Object.entries(demoNames).map(([key,label])=>`<option value="${key}" ${account()===key?'selected':''}>${escape(label)}</option>`).join('')}</select>
    </label><a href="/chat">Open Telegram simulator </a></div></div>` : '');
}
function sidebar() {
  const select = (label,action,id,current,detail='') => `<button type="button" data-action="${action}" data-id="${id}" ${current?'aria-current="page"':''}>${escape(label)}
    ${detail?`<span>${escape(detail)}</span>`:''}</button>`;
  return (session.classes.length ? `<section><small>YOUR CLASSES</small>${session.classes.map(c=>select(c.name,'class',c.id,role==='teacher'&&classroom===c.id,c.grade)).join('')}</section>` : '')
    +(role==='teacher' && classroom ? `<section><small>CLASSROOM</small>
    ${select('Attention','tab','attention',tab==='attention')}${select('Assignments','tab','assignments',tab==='assignments')}${select('Roster','tab','roster',tab==='roster')}</section>` : '')
    + (session.student || session.coordinator || session.teacher ? `<section><small>WORKSPACES</small>
    ${session.student?select('My assignments','role','student',role==='student'):''}
    ${session.coordinator?select('School overview','role','operations',role==='operations'):''}
    ${session.teacher||session.coordinator?select('Create class','create-class',0,false):''}</section>` : '');
}
function hero(eyebrow,title,subtitle,actions='') {
  return `<div class="hero"><div><p class="kicker">${eyebrow}</p><h1>${title}</h1>
    ${subtitle?`<p>${subtitle}</p>`:''}</div>${actions?`<div class="actions">${actions}</div>`:''}</div>`;
}
function panel(title,description,body,action='') {
  return `<section class="panel"><div class="panel-heading"><div><h2>${title}</h2>
    ${description?`<p>${description}</p>`:''}</div>${action}</div>${body}</section>`;
}
function metrics(items) {
  return '<div class="metrics">'+['blocked','silent','review','overdue'].map(key=>`<div class="metric ${key}"><span>${reasons[key]}</span>
    <strong>${items.filter(row=>row.reason===key).length}</strong></div>`).join('')+'</div>';
}
function studentLine(row,label,description,action) {
  return `<li><div class="main identity-chip"><span class="monogram" aria-hidden="true">${initials(row.student || row.name)}</span>
    <div><h3>${escape(row.student || row.name)}</h3><p>${description}</p></div></div>
    <div class="item-action">${label}${action}</div></li>`;
}
function showTeacher() {
  const cls = board.classroom;
  const intro = hero('Teaching workspace',escape(cls.name),
    tab==='attention'?'See who needs a check-in and what changed since you last opened the class.':
      tab==='assignments'?'Publish work, review status, and correct deadlines.':'See who is linked to Telegram and manage student invites.',
    button('New assignment','new-assignment','primary')+button('Class pulse','pulse')+button('Run reminders','remind'));
  if (tab==='roster') {
    const lines = board.students.map(r=>studentLine(r,tag(r.linked?'Linked':'Invite pending',r.linked?'':'unlinked'),
      r.linked?'Can receive Telegram updates':'Waiting for a Telegram account',
      r.linked?'':button('Reissue invite','reinvite','link',r.id))).join('');
    return render(intro+panel('Student roster',board.students.length+' student'+(board.students.length===1?'':'s'),
      lines?`<ul class="queue">${lines}</ul>`:'<p class="empty">Add a student to this class.</p>',
      button('Invite student','invite')),sidebar());
  }
  if (tab==='assignments') {
    const sections = board.assignments.map(a=>{
      const rows = board.work.filter(w=>w.assignment_id===a.id);
      return panel(escape(a.title),a.cancelled?'Cancelled':'Due '+time(a.due),
        `<div class="block note">${escape(a.instructions)}</div><ul class="queue">${rows.map(r=>
          studentLine(r,tag(states[status(r)],status(r)),escape(r.note || 'No progress note'),
            button('Open work','work','link',r.id))).join('')}</ul>`,
        a.cancelled?'':button('Edit assignment','edit-assignment','',a.id));
    });
    return render(intro+(sections.length?`<div class="stack">${sections.join('')}</div>`:
      panel('Assignments','','<p class="empty">Publish your first assignment to get started.</p>')),sidebar());
  }
  const descriptions = {review:'Submission awaiting feedback',silent:'No acknowledgement near the deadline',
    overdue:'Deadline passed',unlinked:'Telegram account still unlinked',blocked:'Asked for help'};
  const queue = board.attention.map(w=>studentLine(w,tag(reasons[w.reason],w.reason),
    escape(w.title+' · '+(w.reason==='blocked' && w.note ? w.note : descriptions[w.reason])),
    button(w.reason==='review'?'Review work':'Open work','work','link',w.id))).join('');
  const recent = board.recent.map(e=>`<li><strong>${escape(e.actor ? e.actor+' '+(events[e.kind] || e.kind.replaceAll('_',' ')) : events[e.kind])}</strong>
    <small>${escape(e.title)} · ${time(e.created)}</small></li>`).join('');
  return render(intro+metrics(board.attention)+`<div class="workspace-columns">
    ${panel('Attention queue','Ordered by who needs a response first.',queue?`<ul class="queue">${queue}</ul>`:
      '<p class="empty">Nobody needs attention right now.</p>')}
    <div class="stack">${panel('Recent activity','',recent?`<ul class="timeline">${recent}</ul>`:
      '<p class="empty">New class activity will appear here.</p>')}
    ${panel('Class roster','',`<div class="block"><strong>${board.students.filter(s=>s.linked).length} of ${board.students.length} linked</strong>
      <p class="muted">Linked students can receive Telegram updates.</p></div>`,button('View roster','tab','link','roster'))}</div></div>`,sidebar());
}
async function showStudent() {
  const jobs = await api('/student');
  const cards = jobs.map(w=>`<article class="panel student-card">
    ${tag(states[status(w)],status(w))}<h3>${escape(w.title)}</h3>
    <small>${escape(w.class_name)} · Due ${time(w.due)}</small>
    <p class="note">${escape(w.instructions)}</p><div class="actions">${button('Open assignment','work','',w.id)}</div>
  </article>`).join('');
  render(hero('Student workspace','My assignments','Find due dates, send work, and read feedback.')
    +(cards?`<div class="student-list">${cards}</div>`:panel('Upcoming work','','<p class="empty">Your teacher has not assigned work yet.</p>')),
  session.classes.length||session.coordinator?sidebar():'');
}
async function showOperations() {
  const data = await api('/operations');
  const grid = data.classes.map(c=>`<tr><td><strong>${escape(c.name)}</strong><br><small>${escape(c.grade)}</small></td>
    <td>${c.teachers}</td><td>${c.students}</td><td>${c.completed}/${c.assigned}</td><td>${c.attention}</td>
    <td>${button('Manage teachers','teachers','',c.id)}</td></tr>`).join('');
  render(hero('Coordinator workspace','School overview','Operational counts for your school.',button('Create class','create-class','primary'))
    +panel('Classes','',`<div class="scroll-table"><table><thead><tr><th>Class</th><th>Teachers</th><th>Students</th>
    <th>Completed</th><th>Attention</th><th>Access</th></tr></thead><tbody>${grid}</tbody></table></div>`),sidebar());
}
async function refresh() {
  session = await api('/session');
  drawHeader();
  if (!session.linked) {
    render(hero('Telegram account','Join your classroom','Enter the one-time invite from your school.')+
      panel('Link your account','',`<div class="block"><form data-form="link">
      <label class="field">Invite code<input name="code" required maxlength="60" autocomplete="off"></label>
      ${demo?`<small>Walkthrough invite <strong>${escape(demo.invite)}</strong></small>`:''}
      <div class="actions"><button class="btn primary">Link account</button></div></form></div>`));
    return;
  }
  if (!role) role = session.classes.length ? 'teacher' : session.student ? 'student' : session.coordinator ? 'operations' : 'teacher';
  if (role==='teacher') {
    classroom = session.classes.some(c=>c.id===classroom) ? classroom : session.classes[0]?.id;
    if (!classroom) return render(hero('Teaching workspace','Your classes','Create a class to assign work.',
      button('Create class','create-class','primary')),sidebar());
    board = await api('/classes/'+classroom);
    showTeacher();
  } else if (role==='student') await showStudent();
  else await showOperations();
}
function dialog(title,body) {
  $('#dialog').innerHTML = `<div class="dialog-head"><h2 id="dialog-title">${title}</h2>
    <button type="button" class="btn" data-action="close">Close</button></div><div class="dialog-body">${body}</div>`;
  if (!$('#dialog').open) $('#dialog').showModal();
}
function field(name,label,type='text',value='',required=true) {
  return `<label class="field">${label}${type==='area'?`<textarea name="${name}" ${required?'required':''}>${escape(value)}</textarea>`:
    `<input name="${name}" type="${type}" ${required?'required':''} value="${escape(value)}">`}</label>`;
}
function submit(label) { return `<div class="actions"><button class="btn primary">${label}</button></div>`; }
function assignmentDialog() {
  dialog('New assignment',`<form data-form="proposal">${field('text','Describe the work and deadline','area')}
    ${submit('Draft from message')}</form><p id="proposal-result" class="callout" hidden></p><hr>
    <form data-form="publish">${field('title','Title')}${field('instructions','Instructions','area')}
    ${field('deadlineLocal','Deadline in IST','datetime-local')}
    <fieldset><legend>Assign to</legend><label><input type="radio" name="audience" value="class" checked> Whole class</label>
    <label><input type="radio" name="audience" value="group"> Selected students</label>
    ${board.students.map(s=>`<label><input type="checkbox" name="students" value="${s.id}" disabled> ${escape(s.name)}</label>`).join('')}
    </fieldset>${submit('Publish assignment')}</form>`);
}
async function workDialog(id) {
  const w = await api('/work/'+id+'?as='+role);
  const live = !w.cancelled&&!['submitted','completed'].includes(w.status);
  const uploads = w.submissions.map(s=>`<div class="history"><strong>${escape(s.name || 'Text submission')}</strong>
    <p class="note">${escape(s.body)}</p><small>${time(s.created)}</small>
    ${s.kind?`<div class="actions">${s.has_preview?button('Show photo','preview','link',s.id):''}
      ${button('Download file','download','link',s.id)}</div>`:''}
    ${s.photo_note?`<p class="callout alert">${escape(s.photo_note)}</p>`:''}</div>`).join('');
  const feedback = w.feedback.map(f=>`<div class="history"><strong>${escape(f.teacher)} · ${states[f.verdict]}</strong>
    <p class="note">${escape(f.body)}</p><small>${time(f.created)}</small></div>`).join('');
  const reminders = w.reminders.map(r=>`<div class="history"><p class="note">${escape(r.text)}</p><small>${time(r.sent_at)}</small></div>`).join('');
  const controls = role==='student'&&live ? `<div class="actions">${button('Acknowledge','ack','',w.id)}</div>
      <form data-form="interpret" data-id="${w.id}">${field('text','Describe what changed','area')}${submit('Interpret update')}</form>
      <p id="progress-result" class="callout" hidden></p>
      <form data-form="progress" data-id="${w.id}"><label class="field">Status<select name="status" class="field-input">
      <option value="in_progress">In progress</option><option value="blocked">Needs help</option><option value="acknowledged">Seen</option></select></label>
      ${field('note','Progress note','text','',false)}${submit('Save progress')}</form>
      <hr><h3>Submit work</h3><form data-form="submit-work" data-id="${w.id}">${field('body','Answer or note','area','',false)}
      <label class="field">Photo or PDF (optional)<input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf"></label>
      ${submit('Send work')}</form>` :
    role==='teacher'&&w.status==='submitted'&&!w.cancelled&&w.submissions.length ? `<form data-form="feedback" data-id="${w.id}">
      <input type="hidden" name="submissionId" value="${w.submissions[0].id}">${field('body','Feedback','area')}
      <label class="field">Outcome<select name="verdict" class="field-input"><option value="completed">Complete</option>
      <option value="needs_revision">Request revision</option></select></label>${submit('Send feedback')}</form>` : '';
  const statusValue = status(w);
  dialog(escape(w.title),`<div>${tag(states[statusValue],statusValue)}<p>${escape(role==='teacher'?w.student+' · ':'')}Due ${time(w.due)}</p>
    <p class="note">${escape(w.instructions)}</p></div>${w.note?`<p class="callout">${escape(w.note)}</p>`:''}
    ${uploads?`<h3>Submission history</h3>${uploads}`:''}${feedback?`<h3>Feedback history</h3>${feedback}`:''}
    ${reminders?`<h3>Reminders</h3>${reminders}`:''}${controls}`);
}
function inviteDialog(code) {
  const link = session.bot ? 'https://t.me/'+session.bot+'?start='+code : '';
  dialog('Student or teacher invite',`<p>Share this with the roster member. The code can be used once and expires after 72 hours.</p>
    <p class="callout"><strong>${escape(code)}</strong></p>${link?`<a href="${escape(link)}">Open Telegram invite</a>`:''}`);
}
async function teachersDialog(id) {
  const data = await api('/operations');
  dialog('Teaching access',`<form data-form="teacher-add" data-id="${id}"><label class="field">Existing teacher
    <select name="teacherId" class="field-input">${data.teachers.map(t=>`<option value="${t.id}">${escape(t.name)}</option>`).join('')}</select></label>
    ${submit('Grant access to this class')}</form><hr><form data-form="teacher-invite" data-id="${id}">
    ${field('name','New teacher name')}${submit('Create teacher invite')}</form>`);
}
async function attachment(id,preview,target) {
  const raw = await fetch('/api/attachments/'+id+'?as='+role+(preview?'&preview=1':''),{headers:auth()});
  if (!raw.ok) throw Error('This attachment could not be opened.');
  const objectUrl = URL.createObjectURL(await raw.blob());
  if (preview) {
    imageUrls.push(objectUrl);
    const img = new Image();
    img.alt = 'Submitted homework photo';
    img.src = objectUrl;
    target.closest('.history').append(img);
    target.disabled = true;
  } else {
    const filename = raw.headers.get('Content-Disposition')?.split("''")[1];
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename ? decodeURIComponent(filename) : 'homework';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
  }
}
const actions = {
  close:()=>$('#dialog').close(),
  class:async id=>{classroom=Number(id);role='teacher';tab='attention';await refresh();},
  tab:async id=>{tab=id;showTeacher();},
  role:async id=>{role=id;await refresh();},
  'new-assignment':assignmentDialog,
  'edit-assignment':id=>{
    const a=board.assignments.find(item=>item.id===Number(id));
    dialog('Edit assignment',`<form data-form="revise" data-id="${id}"><input type="hidden" name="version" value="${a.version}">
      ${field('instructions','Instructions','area',a.instructions)}${field('deadlineLocal','Deadline in IST','datetime-local',local(a.due))}
      ${submit('Save changes')}</form><hr>${button('Cancel this assignment','cancel-confirm','danger',id)}`);
  },
  'cancel-confirm':id=>{
    const a=board.assignments.find(item=>item.id===Number(id));
    dialog('Cancel assignment?',`<p>Students will receive a cancellation and can no longer submit this work.</p>
      <form data-form="cancel" data-id="${id}"><input type="hidden" name="version" value="${a.version}">${submit('Confirm cancellation')}</form>
      ${button('Back to edit','edit-assignment','',id)}`);
  },
  invite:()=>dialog('Invite student',`<form data-form="invite">${field('name','Student’s roster name')}${submit('Create invite')}</form>`),
  reinvite:async id=>inviteDialog((await api('/classes/'+classroom+'/invites',{personId:Number(id)})).code),
  pulse:async()=>dialog('Class pulse',`<p class="note">${escape((await api('/classes/'+classroom+'/pulse')).text)}</p>`),
  remind:async()=>{
    const r=await api('/classes/'+classroom+'/reminders',{});
    toast(r.queued===0?'No new reminders due.':`${r.queued} reminder${r.queued===1?'':'s'} queued.${r.quiet?' Delivery resumes at 7:00 am IST.':''}`);
    await refresh();
  },
  work:workDialog,
  ack:async id=>{await api('/work/'+id+'/progress',{status:'acknowledged'});await workDialog(id);toast('Acknowledged.');},
  preview:(id,target)=>attachment(id,true,target),
  download:(id,target)=>attachment(id,false,target),
  'create-class':()=>dialog('Create class',`<form data-form="create-class">${field('name','Class name')}${field('grade','Grade')}${submit('Create class')}</form>`),
  teachers:teachersDialog
};
$('#dialog').addEventListener('close',()=>{
  imageUrls.forEach(URL.revokeObjectURL);
  imageUrls=[];
});
document.addEventListener('click',async e=>{
  const target=e.target.closest('button[data-action]');
  if (!target||target.disabled) return;
  const action=actions[target.dataset.action];
  if (!action) return;
  target.disabled=true;
  try {await action(target.dataset.id,target);}
  catch(error){toast(error.message);}
  finally {if(target.dataset.action!=='preview'||!target.closest('.history')?.querySelector('img'))target.disabled=false;}
});
document.addEventListener('change',async e=>{
  if (e.target.id==='account') {
    sessionStorage.setItem('classroom.demoAccount',e.target.value);
    role=null;tab='attention';classroom=null;
    await refresh().catch(error=>toast(error.message));
  }
  if (e.target.name==='audience') e.target.form.querySelectorAll('[name=students]').forEach(x=>x.disabled=e.target.value==='class');
});
async function upload(file) {
  if (!file?.size) return undefined;
  if (file.size>5*1024*1024) throw Error('Choose a file 5 MB or smaller.');
  const reader = new FileReader();
  return new Promise((resolve,reject)=>{
    reader.onload=()=>resolve({name:file.name,data:String(reader.result).split(',')[1]});
    reader.onerror=()=>reject(Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}
async function save(form) {
  const send=(path,body,method)=>api(path,body,method,form);
  const values=new FormData(form);
  const get=name=>values.get(name);
  const id=form.dataset.id;
  const type=form.dataset.form;
  if (type==='proposal') {
    const result=await send('/classes/'+classroom+'/proposal',{text:get('text')});
    const hint=$('#proposal-result');
    hint.hidden=false;
    hint.textContent=result.question || 'Review the draft fields and choose who should receive the assignment.';
    if (!result.question) {
      const fields=$('[data-form=publish]').elements;
      fields.title.value=result.title; fields.instructions.value=result.instructions; fields.deadlineLocal.value=local(result.due);
    }
    return;
  }
  if (type==='interpret') {
    const result=await send('/work/'+id+'/interpret',{text:get('text')});
    const hint=$('#progress-result');
    hint.hidden=false;
    hint.textContent=result.question || 'Review the suggested status before saving.';
    if (!result.question) {
      const fields=$('[data-form=progress]').elements;
      fields.status.value=result.status; fields.note.value=result.note;
    }
    return;
  }
  if (type==='link') await send('/link',{code:get('code')});
  else if (type==='publish') {
    await send('/classes/'+classroom+'/assignments',{title:get('title'),instructions:get('instructions'),
      deadlineLocal:get('deadlineLocal'),studentIds:get('audience')==='group'?values.getAll('students').map(Number):undefined});
    tab='assignments';
  } else if (type==='revise') {
    const old=board.assignments.find(a=>a.id===Number(id));
    await send('/assignments/'+id,{instructions:get('instructions'),deadlineLocal:get('deadlineLocal')!==local(old.due)?get('deadlineLocal'):undefined,
      version:Number(get('version'))},'PATCH');
  } else if (type==='cancel') await send('/assignments/'+id,{version:Number(get('version')),cancel:true},'PATCH');
  else if (type==='progress') await send('/work/'+id+'/progress',{status:get('status'),note:get('note')});
  else if (type==='submit-work') {
    const result=await send('/work/'+id+'/submit',{body:get('body'),file:await upload(get('file'))});
    if (result.duplicate){toast('Your teacher already has this submission.');return;}
  } else if (type==='feedback') await send('/work/'+id+'/feedback',{body:get('body'),verdict:get('verdict'),submissionId:Number(get('submissionId'))});
  else if (type==='invite'||type==='teacher-invite') {
    const {code}=await send('/classes/'+(id||classroom)+'/invites',{name:get('name'),role:id?'teacher':'student'});
    await refresh();
    inviteDialog(code);
    return;
  } else if (type==='create-class') {
    const result=await send('/classes',{name:get('name'),grade:get('grade')});
    if (session.teacher) {classroom=result.id;role='teacher';tab='roster';}
  } else if (type==='teacher-add') await send('/classes/'+id+'/teachers',{teacherId:Number(get('teacherId'))});
  if ($('#dialog').open) $('#dialog').close();
  await refresh();
  const messages={publish:'Assignment published.',revise:'Assignment updated.',cancel:'Assignment cancelled.',
    progress:'Progress saved.','submit-work':'Work submitted.',feedback:'Feedback saved for Telegram delivery.',
    link:'Account linked.','create-class':'Class created.','teacher-add':'Teaching access granted.'};
  toast(messages[type] || 'Saved.');
}
document.addEventListener('submit',async e=>{
  const form=e.target;
  if (!form.dataset.form) return;
  e.preventDefault();
  const submitter=e.submitter;
  if (form.dataset.saving) return;
  form.dataset.saving='true';
  if(submitter)submitter.disabled=true;
  try {await save(form);requestKeys.delete(form);}
  catch(error){toast(error.message);}
  finally {delete form.dataset.saving;if(submitter)submitter.disabled=false;}
});
async function init() {
  telegram?.ready();
  telegram?.expand();
  try {
    const probe=await fetch('/healthz');
    if (probe.ok&&(await probe.json()).mode==='local_demo') {
      demo=await api('/demo/config');
      Object.assign(demoNames,demo.accounts);
    }
  } catch {}
  try {await refresh();}
  catch(error){
    drawHeader();
    render(hero('Telegram Mini App','Open your classroom in Telegram',escape(error.message)));
  }
}
void init();
