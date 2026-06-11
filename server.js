const express  = require('express');
const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const QRCode   = require('qrcode');
const pino     = require('pino');
const cors     = require('cors');
const fs       = require('fs');
const path     = require('path');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore }        = require('firebase-admin/firestore');

const app  = express();
app.use(express.json());
app.use(cors());

const PORT    = process.env.PORT    || 3000;
const API_KEY = process.env.API_KEY || '25221104Ck.';
const AUTH_DIR = './auth_info';

// ── Firebase Admin ─────────────────────────────────────────
let db = null;
try {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (serviceAccount.project_id) {
    initializeApp({ credential: cert(serviceAccount) });
    db = getFirestore();
    console.log('[Firebase] Conectado —', serviceAccount.project_id);
  } else {
    console.warn('[Firebase] FIREBASE_SERVICE_ACCOUNT não configurado — sessão não será persistida');
  }
} catch(e) {
  console.error('[Firebase] Erro ao inicializar:', e.message);
}

// ── Salvar/carregar sessão no Firebase ─────────────────────
async function saveSessionToFirebase(fileName, data) {
  if (!db) return;
  try {
    const key = fileName.replace(/[.]/g, '_');
    await db.collection('wa_session').doc(key).set({ data, updatedAt: new Date().toISOString() });
  } catch(e) { console.error('[Firebase] Erro ao salvar sessão:', e.message); }
}

async function loadSessionFromFirebase() {
  if (!db) return false;
  try {
    const snap = await db.collection('wa_session').get();
    if (snap.empty) { console.log('[Firebase] Nenhuma sessão salva.'); return false; }
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });
    snap.forEach(doc => {
      const fileName = doc.id.replace(/_/g, '.').replace('creds.', 'creds_').replace('app.', 'app_');
      const fullPath = path.join(AUTH_DIR, doc.id.endsWith('_json') ? doc.id.slice(0,-5)+'.json' : doc.id);
      try { fs.writeFileSync(fullPath, JSON.stringify(doc.data().data)); } catch(e) {}
    });
    console.log('[Firebase] Sessão restaurada —', snap.size, 'arquivo(s)');
    return true;
  } catch(e) {
    console.error('[Firebase] Erro ao carregar sessão:', e.message);
    return false;
  }
}

// ── Estado da conexão ──────────────────────────────────────
let sock             = null;
let qrCodeBase64     = null;
let connectionStatus = 'disconnected';

// ── Middleware de autenticação ─────────────────────────────
function authMiddleware(req, res, next) {
  const key = req.headers['x-api-key'] || req.query.apikey;
  if (key !== API_KEY) return res.status(401).json({ error: 'API key inválida' });
  next();
}

// ── Conectar WhatsApp ──────────────────────────────────────
async function connectWhatsApp() {
  await loadSessionFromFirebase();

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version }          = await fetchLatestBaileysVersion();

  connectionStatus = 'connecting';
  qrCodeBase64     = null;

  sock = makeWASocket({
    version,
    auth:              state,
    logger:            pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser:           ['RastreioExpress', 'Chrome', '1.0.0'],
  });

  // Persistir credenciais no Firebase sempre que atualizarem
  sock.ev.on('creds.update', async () => {
    await saveCreds();
    if (db && fs.existsSync(AUTH_DIR)) {
      const files = fs.readdirSync(AUTH_DIR);
      for (const file of files) {
        try {
          const raw  = fs.readFileSync(path.join(AUTH_DIR, file), 'utf8');
          const data = JSON.parse(raw);
          await saveSessionToFirebase(file, data);
        } catch(e) { /* ignora não-JSON */ }
      }
    }
  });

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      qrCodeBase64     = await QRCode.toDataURL(qr);
      connectionStatus = 'qr_ready';
      console.log('[WA] QR Code gerado — acesse / para escanear');
    }
    if (connection === 'open') {
      connectionStatus = 'connected';
      qrCodeBase64     = null;
      console.log('[WA] Conectado!');
    }
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      connectionStatus = 'disconnected';
      console.log('[WA] Desconectado. Reconectar:', shouldReconnect);
      if (shouldReconnect) setTimeout(() => connectWhatsApp(), 5000);
    }
  });
}

// ── Rotas ──────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>WhatsApp — Rastreio Express</title>
  <meta http-equiv="refresh" content="5">
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:sans-serif;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
    .card{background:#1e1e1e;border-radius:12px;padding:32px;text-align:center;max-width:400px;width:100%}
    h1{font-size:22px;margin-bottom:8px}
    p{color:#aaa;margin-bottom:20px;font-size:14px}
    .badge{display:inline-block;padding:6px 16px;border-radius:20px;font-size:13px;font-weight:600;margin-bottom:20px}
    .connected{background:#00c48c22;color:#00c48c}
    .qr_ready{background:#60a5fa22;color:#60a5fa}
    .connecting,.disconnected{background:#f5a62322;color:#f5a623}
    img{max-width:260px;border-radius:8px;background:#fff;padding:8px}
    .hint{margin-top:12px;font-size:12px;color:#888}
  </style>
</head>
<body>
  <div class="card">
    <h1>📱 WhatsApp</h1>
    <p>Rastreio Express — Notificações automáticas</p>
    <span class="badge ${connectionStatus}">
      ${ connectionStatus==='connected' ? '✅ Conectado e funcionando' :
         connectionStatus==='qr_ready'  ? '📷 Escaneie o QR Code' :
                                          '⏳ Conectando...' }
    </span><br>
    ${ qrCodeBase64
      ? `<img src="${qrCodeBase64}" alt="QR Code"><p class="hint">WhatsApp → Aparelhos conectados → Conectar aparelho</p>`
      : connectionStatus==='connected'
        ? `<p style="color:#00c48c;font-size:15px;margin-top:8px">Pronto para enviar mensagens!</p>`
        : `<p class="hint">Aguardando QR Code...</p>` }
  </div>
</body>
</html>`);
});

app.get('/status', (req, res) => {
  res.json({ status: connectionStatus, hasQR: !!qrCodeBase64 });
});

app.post('/send', authMiddleware, async (req, res) => {
  const { phone, message } = req.body;
  if (!phone || !message) return res.status(400).json({ error: 'phone e message obrigatórios' });
  if (connectionStatus !== 'connected') return res.status(503).json({ error: 'WhatsApp não conectado', status: connectionStatus });
  try {
    const clean = phone.replace(/\D/g, '');
    const jid   = (clean.startsWith('55') ? clean : `55${clean}`) + '@s.whatsapp.net';
    await sock.sendMessage(jid, { text: message });
    console.log('[WA] Mensagem enviada →', jid);
    res.json({ success: true, to: jid });
  } catch(e) {
    console.error('[WA] Erro ao enviar:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Iniciar ────────────────────────────────────────────────
connectWhatsApp();
app.listen(PORT, () => console.log('[Server] Porta', PORT));
