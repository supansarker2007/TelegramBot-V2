require('dotenv').config();
const express = require('express');

const app = express();
app.use(express.json({ limit: '32kb' }));

const { BOT_TOKEN, WEBHOOK_SECRET, INTERNAL_API_SECRET } = process.env;
const ADMIN_API_URL = (process.env.ADMIN_API_URL || '').replace(/\/$/, '');
const WEBHOOK_URL = process.env.WEBHOOK_URL ||
  (process.env.RENDER_EXTERNAL_URL ? `${process.env.RENDER_EXTERNAL_URL}/webhook` : '');
const PORT = Number(process.env.PORT || 3000);

if (!BOT_TOKEN || !WEBHOOK_SECRET || !WEBHOOK_URL) {
  throw new Error('Missing BOT_TOKEN, WEBHOOK_SECRET or public webhook URL.');
}

const API = `https://api.telegram.org/bot${BOT_TOKEN}`;
const recentTickets = new Map();

async function telegram(method, payload) {
  const response = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || 'Telegram API error');
  return data;
}

async function sendText(chatId, text) {
  return telegram('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
}

app.get('/', (_req, res) => {
  res.type('text').send('GS6 Public Support Bot is online.');
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'gs6-public-support' });
});

// Private server-to-server endpoint used by SKHYPER to deliver owner replies.
app.post('/internal/reply', async (req, res) => {
  const supplied = req.get('x-internal-api-secret') || '';
  if (!INTERNAL_API_SECRET || supplied.length !== INTERNAL_API_SECRET.length ||
      !require('node:crypto').timingSafeEqual(Buffer.from(supplied), Buffer.from(INTERNAL_API_SECRET))) {
    return res.status(403).json({ ok: false, error: 'Forbidden.' });
  }

  const chatId = String(req.body?.chatId || '');
  const message = String(req.body?.message || '').trim();
  if (!/^-?\d{1,20}$/.test(chatId) || !message || message.length > 4000) {
    return res.status(400).json({ ok: false, error: 'Invalid reply payload.' });
  }

  try {
    await sendText(chatId, message);
    return res.json({ ok: true });
  } catch (error) {
    console.error('Support reply delivery failed:', error.message);
    return res.status(502).json({ ok: false, error: 'Telegram delivery failed.' });
  }
});

async function handleMessage(message) {
  if (typeof message.text !== 'string') return;
  const text = message.text.trim();
  const chatId = message.chat?.id;
  const privateChat = message.chat?.type === 'private';

  if (/^\/start(?:@\w+)?$/i.test(text)) {
    return sendText(chatId,
      '👋 Welcome to GS6 Public Support!\n\nNeed help? Send:\n/support Your question or problem\n\nOur support team will review your request.');
  }

  if (/^\/help(?:@\w+)?$/i.test(text)) {
    return sendText(chatId,
      '📚 GS6 Support Help\n\n/support Your message — create a support ticket\n/cancel — cancel the current request\n\nPlease do not send passwords, login codes or private payment details.');
  }

  if (/^\/cancel(?:@\w+)?$/i.test(text)) {
    return sendText(chatId, 'No active form is running. To contact support, use /support followed by your message.');
  }

  const supportMatch = text.match(/^\/support(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  // Accept both /support Your message and ordinary private-chat text.
  const isSupportMessage = Boolean(supportMatch) || (!text.startsWith('/') && text.length > 0);
  if (isSupportMessage) {
    if (!privateChat) return sendText(chatId, 'For privacy, please send me a private message.');
    const issue = String(supportMatch ? (supportMatch[1] || '') : text).trim();
    if (issue.length < 3) return sendText(chatId, 'Please include your question. Example:\n/support I need help with...');
    if (issue.length > 2000) return sendText(chatId, 'Please keep your support message under 2000 characters.');
    if (!ADMIN_API_URL || !INTERNAL_API_SECRET) {
      return sendText(chatId, '⚠️ Support is temporarily unavailable. Please try again later.');
    }

    const userId = String(message.from?.id || '');
    const last = recentTickets.get(userId) || 0;
    if (Date.now() - last < 45000) {
      return sendText(chatId, '⏳ Please wait a little before opening another ticket.');
    }

    const response = await fetch(`${ADMIN_API_URL}/internal/public/support`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-internal-api-secret': INTERNAL_API_SECRET
      },
      body: JSON.stringify({
        userId,
        chatId: String(chatId),
        username: message.from?.username || '',
        firstName: message.from?.first_name || '',
        message: issue
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || 'Support API unavailable');
    recentTickets.set(userId, Date.now());
    return sendText(chatId, `✅ Your support request has been received.\nTicket ID: #${result.ticketId}\n\nOur team will reply here.`);
  }

  if (!privateChat) return;
  return sendText(chatId, 'To contact the support team, send /support followed by your question. Use /help to see all commands.');
}

app.post('/webhook', (req, res) => {
  if (req.get('X-Telegram-Bot-Api-Secret-Token') !== WEBHOOK_SECRET) {
    console.error('Rejected webhook request: Telegram secret header mismatch.');
    return res.sendStatus(403);
  }
  const message = req.body?.message;
  console.log('Telegram update received:', JSON.stringify({
    updateId: req.body?.update_id,
    chatType: message?.chat?.type,
    textPresent: typeof message?.text === 'string'
  }));
  res.sendStatus(200);
  if (message) {
    handleMessage(message).catch((error) => {
      console.error('Message handler failed:', error.message);
      sendText(message.chat.id, '⚠️ I could not process that request. Please try again later.').catch(() => {});
    });
  }
});

app.listen(PORT, '0.0.0.0', async () => {
  console.log(`GS6 support server listening on ${PORT}`);
  try {
    const me = await telegram('getMe', {});
    console.log('Telegram bot identity verified:', me.result?.username || 'unknown');
    await telegram('setWebhook', {
      url: WEBHOOK_URL,
      secret_token: WEBHOOK_SECRET,
      allowed_updates: ['message']
    });
    const info = await telegram('getWebhookInfo', {});
    console.log('Webhook check:', JSON.stringify({
      url: info.result?.url,
      pending_update_count: info.result?.pending_update_count,
      last_error_date: info.result?.last_error_date,
      last_error_message: info.result?.last_error_message,
      allowed_updates: info.result?.allowed_updates
    }));
    console.log('GS6 Telegram webhook registered.');
  } catch (error) {
    console.error('Webhook registration failed:', error.message);
  }
});
