const $ = selector=>document.querySelector(selector);
let account = sessionStorage.getItem('classroom.demoAccount') || 'teacher';
let config;
const sent = new Map();
async function request(path,body) {
  const response = await fetch('/api/demo/'+path,{method:body?'POST':'GET',headers:{'X-Demo-Account':account,
    ...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});
  const payload = await response.json();
  if (!response.ok) throw Error(payload.error);
  return payload;
}
function show(inbox) {
  const log = $('#chat-items');
  log.replaceChildren();
  const rows = [...inbox,...(sent.get(account) || [])].sort((a,b)=>a.id-b.id);
  if (!rows.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No messages yet.';
    log.append(p);
  }
  for (const row of rows) {
    const div = document.createElement('div');
    div.className = 'bubble'+(row.from==='user'?' user':'');
    div.textContent = row.text;
    for (const item of row.markup?.inline_keyboard?.flat() || []) {
      const button = document.createElement('button');
      button.className = 'btn';
      button.type = 'button';
      button.textContent = item.text;
      button.onclick = ()=>send({callback:item.callback_data},item.text,button);
      if (item.callback_data) div.append(document.createElement('br'),button);
    }
    log.append(div);
  }
  log.scrollTop = log.scrollHeight;
}
async function sync() {
  const active = account;
  const inbox = await request('messages');
  if (active!==account) return;
  show(inbox);
  $('#chat-tip').textContent = account==='kabir' ? 'Link using /link '+config.invite :
    account==='teacher' ? 'Try /assign, /pulse, or /remind. Open the Mini App to edit a deadline or review work.' :
    'Try /work to see what is due. Send a short update or use /submit followed by your answer.';
}
async function send(body,label,button) {
  const active = account;
  const prior = await request('messages').catch(()=>[]);
  const list = sent.get(active) || [];
  const sequence = Math.max(0,...prior.map(item=>item.id),...list.map(item=>item.id));
  list.push({id:sequence+0.1,from:'user',text:label});
  sent.set(active,list);
  if (button) button.disabled=true;
  try {
    const inbox = await request('chat',body);
    if (active===account) show(inbox);
  } catch(error){$('#chat-tip').textContent = error.message;}
  finally {if(button)button.disabled=false;}
}
$('#chat-account').addEventListener('change',e=>{
  account=e.target.value;
  sessionStorage.setItem('classroom.demoAccount',account);
  void sync();
});
$('#chat-form').addEventListener('submit',e=>{
  e.preventDefault();
  const field=$('#chat-message');
  const text=field.value.trim();
  if (!text) return;
  field.value='';
  if (e.submitter) e.submitter.disabled=true;
  void send({text},text,e.submitter);
});
try {
  config = await request('config');
  for (const [id,name] of Object.entries(config.accounts)) {
    const option = document.createElement('option');
    option.value=id;
    option.textContent=name;
    option.selected=account===id;
    $('#chat-account').append(option);
  }
  await sync();
  setInterval(()=>void sync().catch(()=>{}),3000);
} catch(error){$('#chat-tip').textContent=error.message;}
