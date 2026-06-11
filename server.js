const express = require('express');
const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const pino = require('pino');
const cors = require('cors');
const fs = require('fs');

const app = express();
app.use(express.json());
app.use(cors());

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || 'minha-chave-secreta';

// Estado da conexão
let sock = null;
let qrCodeBase64 = null;
let connectionStatus = 'disconnected'; // disconnected | connecting | connected

// ── Middleware de autenticação ─────────────────────────────
function authMiddleware(req, res, next) {
  const key = req.headers['x-api-key'] || req.query.apikey;
  if (key !== API_KEY) return res.status(401).json({ error: 'API key inválida' });
  next();
}

// ── Iniciar conexão WhatsApp ───────────────────────────────
async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const { version } = await fetchLatestBaileysVersion();

  connectionStatus = 'connecting';
  qrCodeBase64 = null;

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['RastreioExpress', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    // Gerar QR Code em base64 para exibir na tela
    if (qr) {
      qrCodeBase64 = await QRCode.toDataURL(qr);
      connectionStatus = 'qr_ready';
      console.log('[WA] QR Code gerado — acesse /qr para escanear');
    }

    if (connection === 'open') {
      connectionStatus = 'connected';
      qrCodeBase64 = null;
      console.log('[WA] Conectado com sucesso!');
    }

    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      connectionStatus = 'disconnected';
      console.log('[WA] Conexão encerrada. Reconectar:', shouldReconnect);
      if (shouldReconnect) {
        setTimeout(() => connectWhatsApp(), 5000);
      }
    }
  });
}

// ── Rotas ──────────────────────────────────────────────────

// Página principal com QR Code
app.get('/', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>WhatsApp — Rastreio Express</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: sans-serif; background: #111; color: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }
        h1 { font-size: 22px; margin-bottom: 8px; }
        p  { color: #aaa; margin-bottom: 24px; font-size: 14px; }
        .card { background: #1e1e1e; border-radius: 12px; padding: 32px; text-align: center; max-width: 400px; width: 100%; }
        .status { display: inline-block; padding: 6px 16px; border-radius: 20px; font-size: 13px; font-weight: 600; margin-bottom: 24px; }
        .connected  { background: #00c48c22; color: #00c48c; }
        .connecting { background: #f5a62322; color: #f5a623; }
        .qr_ready   { background: #60a5fa22; color: #60a5fa; }
        .disconnected { background: #ef444422; color: #ef4444; }
        img { max-width: 260px; border-radius: 8px; background: #fff; padding: 8px; }
        button { margin-top: 20px; padding: 10px 24px; background: #25D366; border: none; border-radius: 8px; color: #fff; font-size: 15px; cursor: pointer; }
      </style>
      <meta http-equiv="refresh" content="5">
    </head>
    <body>
      <div class="card">
        <h1>📱 WhatsApp</h1>
        <p>Rastreio Express — Notificações</p>
        <span class="status ${connectionStatus}">
          ${ connectionStatus === 'connected'   ? '✅ Conectado' :
             connectionStatus === 'qr_ready'    ? '📷 Escaneie o QR Code' :
             connectionStatus === 'connecting'  ? '⏳ Conectando...' :
                                                  '❌ Desconectado' }
        </span>
        <br>
        ${ qrCodeBase64
          ? `<img src="${qrCodeBase64}" alt="QR Code WhatsApp"><br><p style="margin-top:12px;font-size:12px;">Abra o WhatsApp → Aparelhos conectados → Conectar aparelho</p>`
          : connectionStatus === 'connected'
            ? `<p style="color:#00c48c;font-size:16px;">WhatsApp conectado e pronto para enviar mensagens!</p>`
            : `<p>Aguardando QR Code...</p>` }
      </div>
    </body>
    </html>
  `);
});

// Status da conexão
app.get('/status', (req, res) => {
  res.json({ status: connectionStatus, hasQR: !!qrCodeBase64 });
});

// Enviar mensagem — chamado pela Netlify Function
app.post('/send', authMiddleware, async (req, res) => {
  const { phone, message } = req.body;

  if (!phone || !message) {
    return res.status(400).json({ error: 'phone e message são obrigatórios' });
  }

  if (connectionStatus !== 'connected') {
    return res.status(503).json({ error: 'WhatsApp não conectado', status: connectionStatus });
  }

  try {
    // Formata número: remove tudo exceto dígitos, garante 55 na frente
    const clean = phone.replace(/\D/g, '');
    const jid   = (clean.startsWith('55') ? clean : `55${clean}`) + '@s.whatsapp.net';

    await sock.sendMessage(jid, { text: message });
    console.log(`[WA] Mensagem enviada para ${jid}`);
    res.json({ success: true, to: jid });
  } catch(e) {
    console.error('[WA] Erro ao enviar:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Iniciar ────────────────────────────────────────────────
connectWhatsApp();
app.listen(PORT, () => console.log(`[Server] Rodando na porta ${PORT}`));
