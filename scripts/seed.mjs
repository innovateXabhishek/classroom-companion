import { openStore } from '../src/store.mjs';
import { createDomain } from '../src/domain.mjs';
import { seedPilot } from '../src/seed.mjs';

const env = process.env;
const ids = {teacher:env.PILOT_TEACHER_TG_ID,aanaya:env.PILOT_LINKED_STUDENT_TG_ID,coordinator:env.PILOT_COORDINATOR_TG_ID};
if (!Object.values(ids).every(id=>/^[1-9]\d{0,15}$/.test(id || '')) || new Set(Object.values(ids)).size!==3)
  throw Error('Set three distinct numeric PILOT_*_TG_ID values in .env.');
const store = openStore(env.DB_PATH || './data/classroom.sqlite');
try {
  const data = seedPilot(createDomain(store,{appUrl:env.APP_URL}),ids);
  console.log('Greenfield · 8A · Anjali Rao (teacher), Aanya Sharma (linked), Kabir Mehta (unlinked).');
  console.log('Single-use code for Kabir, valid for 72 hours:',data.invite.code);
  if (env.TELEGRAM_BOT_USERNAME) console.log(`https://t.me/${env.TELEGRAM_BOT_USERNAME}?start=${data.invite.code}`);
} finally {store.db.close();}
