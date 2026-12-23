require('dotenv').config();
const express = require('express');
const app = express();
app.use(express.json());
const { BOT_TOKEN, WEBHOOK_SECRET } = process.env;
const WEBHOOK_URL = process.env.WEBHOOK_URL || (process.env.RENDER_EXTERNAL_URL ? `${process.env.RENDER_EXTERNAL_URL}/webhook` : '');
const PORT = Number(process.env.PORT || 3000);
if (!BOT_TOKEN || !WEBHOOK_SECRET || !WEBHOOK_URL) throw new Error('Missing BOT_TOKEN, WEBHOOK_SECRET or WEBHOOK_URL');
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;
async function telegram(method, payload) {
  const r = await fetch(`${API}/${method}`, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  const data = await r.json();
  if (!r.ok || !data.ok) throw new Error(data.description || 'Telegram API error');
  return data;
}
app.get('/', (_req,res) => res.send('Telegram bot online'));
app.post('/webhook', (req,res) => {
  if (req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) return res.sendStatus(403);
  const msg = req.body?.message;
  res.sendStatus(200);
  if (typeof msg?.text !== 'string') return;
  const reply = /^\/start(?:@\w+)?$/.test(msg.text.trim()) ? 'Hello! Welcome to my bot ❤️' : /^\/help(?:@\w+)?$/.test(msg.text.trim()) ? 'Send any text and I will reply.' : `You said: ${msg.text}`;
  telegram('sendMessage',{chat_id:msg.chat.id,text:reply}).catch(e=>console.error('Reply error:',e.message));
});
app.listen(PORT,'0.0.0.0',async()=>{
  console.log(`Listening on ${PORT}`);
  try { await telegram('setWebhook',{url:WEBHOOK_URL,secret_token:WEBHOOK_SECRET,allowed_updates:['message']}); console.log('Webhook registered'); }
  catch(e) { console.error('Webhook error:',e.message); }
});
