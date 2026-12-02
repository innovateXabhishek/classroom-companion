import { telegramTransport } from '../src/telegram.mjs';

const {TELEGRAM_BOT_TOKEN,APP_URL,TELEGRAM_WEBHOOK_SECRET} = process.env;
if (!TELEGRAM_BOT_TOKEN || !APP_URL?.startsWith('https://') || new URL(APP_URL).origin!==APP_URL)
  throw Error('Set a BotFather token and APP_URL containing only the public HTTPS origin.');
const telegram = telegramTransport(TELEGRAM_BOT_TOKEN);
try {
  const bot = await telegram.call('getMe');
  if (TELEGRAM_WEBHOOK_SECRET) await telegram.call('setWebhook',{
    url:APP_URL+'/telegram/webhook',secret_token:TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query']
  });
  else await telegram.call('deleteWebhook',{drop_pending_updates:false});
  await telegram.call('setChatMenuButton',{menu_button:{type:'web_app',text:'Classroom',web_app:{url:APP_URL}}});
  await telegram.call('setMyCommands',{commands:[
    {command:'app',description:'Open the classroom'}, {command:'help',description:'See classroom commands'},
    {command:'link',description:'Link a school invite'}, {command:'work',description:'List your assignments'},
    {command:'assign',description:'Draft an assignment (teachers)'}, {command:'pulse',description:'See class pulse (teachers)'}
  ]});
  console.log('@'+bot.username);
  console.log('Chat: https://t.me/'+bot.username);
  console.log('Mini App HTTPS origin: '+APP_URL);
  console.log('Open the Mini App from the Classroom button in the bot chat.');
} catch (error) {
  console.error('Telegram setup failed. Verify the bot token, HTTPS origin and network access.',
    /^telegram_\d+$/.test(error.message)?error.message:'');
  process.exitCode=1;
}
