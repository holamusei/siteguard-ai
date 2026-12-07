# SiteGuard AI — Tu sitio web. Siempre monitoreado.

Micro-SaaS en español que monitorea sitios web de verdad: revisiones HTTP/HTTPS
en el servidor, tiempo de respuesta, SSL, incidentes, alertas por correo, AI y
suscripciones Free / Pro US$9.99 / Empresarial US$19.99.

**Nada se inventa:** el uptime y los tiempos salen solo de revisiones reales.
Si un sitio no tiene revisiones, el panel lo dice. Los pagos solo se activan
por webhook verificado. La AI, si no hay clave, dice que no está configurada.

## Arquitectura

```
┌─────────────────┐   HTTP/JSON   ┌──────────────────┐
│  Frontend       │ ─────────────▶│  server.js       │
│  public/        │               │  Express         │
│  HTML/CSS/JS    │               │  · Auth (scrypt) │
└─────────────────┘               │  · API REST      │
                                  │  · Worker 60 s   │
                                  │  · Webhooks HMAC │
                                  └──────┬───────────┘
                                         │
                              ┌──────────┴───────────┐
                              │ PostgreSQL (Railway) │
                              │ o SQLite local       │
                              │ (data/siteguard.db)  │
                              └──────────────────────┘
```

- Un solo servicio en Railway: `node server.js`, puerto `PORT` (8080).
- Worker: `setInterval` cada 60 s + una pasada al arrancar. Revisa solo los
  sitios vencidos según su intervalo (plan Free 10 min, Pro 5 min,
  Empresarial 1 min).
- Cada revisión: resolución DNS + bloqueo SSRF (IP privada/localhost),
  `GET` real con timeout de 10 s, hasta 3 reintentos, y revisión SSL
  (TLS) solo para HTTPS y planes con SSL. Si el certificado no se puede
  verificar de verdad, se guarda `ssl_error: "No se pudo verificar"`,
  nunca una fecha inventada.

## Esquema de base de datos

| Tabla | Contenido |
|---|---|
| users | id, name, email (único), password_hash (scrypt), role (`user`/`admin`), created_at |
| sessions | id, user_id, token, created_at |
| plans | code, name, price_usd, max_sites, interval_minutes, history_days, ssl/email/ai/advanced |
| subscriptions | user_id (único), plan_code, status (`active`/`canceled`/`past_due`/`expired`/`suspended`), período, provider |
| websites | user_id, name, url, interval_minutes, paused, last_checked_at/status/code/ms |
| checks | website_id, status (`online`/`offline`), status_code, response_ms, ssl_days_left, ssl_error, error, checked_at |
| incidents | website_id, started_at, ended_at, status (`open`/`recovered`), reason, summary |
| notifications | user_id, website_id, type, title, message, sent_email, created_at, read_at |
| payments | user_id, subscription_id, amount_usd, currency, status, provider, provider_tx_id, confirmed_at |
| webhook_events | provider, event_type, payload, signature_valid, received_at |
| audit_logs | user_id, action, detail, created_at |
| contact_messages | name, email, message, created_at |
| settings | key, value |

Planes por defecto: `free` (1 sitio, 10 min, 1 día), `pro` (US$9.99, 10 sitios,
5 min, 30 días, SSL, email, AI), `business` (US$19.99, 30 sitios, 1 min,
90 días, informes avanzados). La primera cuenta registrada es `admin`.

## Variables de entorno

Ver `.env.example`. En Railway se ponen en el servicio → Variables.

| Variable | Para qué | Obligatoria |
|---|---|---|
| `DATABASE_URL` | PostgreSQL (Railway la pone sola al añadir el plugin) | En Railway sí |
| `PORT` | Puerto del servidor | La pone Railway |
| `SESSION_SECRET` | Firmar las sesiones | Sí, genera una larga |
| `PAYMENT_WEBHOOK_SECRET` | Verificar la firma HMAC de los webhooks de pago | Para cobrar de verdad |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_PLAN_ID` | Suscripciones PayPal | Para cobrar con PayPal |
| `CARD_GATEWAY_API_KEY`, `CARD_GATEWAY_SECRET` | Pasarela de tarjetas | Para cobrar con tarjeta |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Alertas por correo (SMTP) | Para alertas |
| `RESEND_API_KEY` | Alertas por correo (Resend, alternativa a SMTP) | Alternativa |
| `OPENAI_API_KEY` (o `AI_API_KEY`) | Explicaciones e informes de AI | Para la AI |

Sin proveedor de pago, el checkout devuelve `awaiting_configuration` y el
plan no cambia. Sin email, las notificaciones quedan guardadas en la app y
dicen que el email no está configurado. Sin clave de AI, `/api/ai/explain`
devuelve el mensaje de configuración.

## Despliegue en Railway + GitHub

El repositorio ya existe: **https://github.com/holamusei/siteguard-ai**
El proyecto de Railway ya existe: **SiteGuard AI**, con PostgreSQL añadido
y en línea.

1. Sube este proyecto al repositorio (desde la terminal, o con
   "Add file → Upload files" en la web de GitHub):
   ```bash
   git init
   git add .
   git commit -m "SiteGuard AI v1"
   git branch -M main
   git remote add origin https://github.com/holamusei/siteguard-ai.git
   git push -u origin main
   ```
   No subas `node_modules/`, `.env` ni `data/` (ya están en `.gitignore`).
2. En Railway, en el proyecto **SiteGuard AI** → New Service → GitHub Repo →
   conecta la cuenta `holamusei` y elige `holamusei/siteguard-ai`.
   (El servicio vacío `athletic-joy` que quedó creado se puede eliminar.)
3. Añade las variables de entorno del servicio (las de la tabla de arriba,
   al menos `SESSION_SECRET`; `DATABASE_URL` ya la pone el plugin de
   PostgreSQL al estar en el mismo proyecto).
4. Railway despliega solo con cada `push` a `main`. Genera el dominio en
   Settings → Networking → Generate Domain.
5. Abre el dominio, regístrate (la primera cuenta es administradora) y
   añade tu primer sitio.

## Desarrollo local

```bash
npm install
cp .env.example .env   # opcional; sin DATABASE_URL usa SQLite local
node server.js         # http://localhost:8080
```

## Lista de pruebas

- [ ] La landing carga en español, sin textos en inglés.
- [ ] Registro crea la primera cuenta como administradora.
- [ ] Login con correo/contraseña incorrectos es rechazado.
- [ ] Añadir `https://example.com` hace una revisión real (HTTP 200) y
      aparece en el panel con su tiempo en ms.
- [ ] "Revisar ahora" hace una revisión nueva y actualiza la hora.
- [ ] Añadir `http://127.0.0.1:8080/admin` es rechazado por el guard SSRF.
- [ ] Pausar un sitio lo saca del worker; reanudarlo lo vuelve a revisar.
- [ ] El detalle de un sitio muestra historial real de revisiones.
- [ ] Checkout Pro sin credenciales de pago devuelve
      `awaiting_configuration` y no cambia el plan.
- [ ] Un webhook de pago con firma inválida devuelve 401 y no activa nada.
- [ ] AI sin `OPENAI_API_KEY` devuelve el mensaje de configuración.
- [ ] El panel de administrador solo lo ve la primera cuenta (rol admin).
- [ ] En Railway: el servicio arranca, `/api/health` responde `ok: true`,
      y el cron/worker revisa los sitios según su intervalo.
