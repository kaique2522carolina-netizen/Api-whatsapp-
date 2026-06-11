# WhatsApp API — Rastreio Express

Servidor de notificações WhatsApp para o sistema Rastreio Express.

## Como usar

1. Fazer deploy no Render
2. Acessar a URL do serviço e escanear o QR Code
3. Configurar `API_KEY` nas variáveis de ambiente do Render
4. Integrar a URL na Netlify Function do sistema

## Rotas

- `GET /` — Página com QR Code para conectar o WhatsApp
- `GET /status` — Status da conexão
- `POST /send` — Enviar mensagem (requer header `x-api-key`)
