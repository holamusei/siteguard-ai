// SiteGuard AI — servidor único (Node + Express)
// Español. Monitoreo real en el servidor. Sin resultados inventados.
// Base de datos: PostgreSQL si DATABASE_URL está puesta, si no SQLite local.
const express = require('express');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 8080;
const SESSION_SECRET = process.env.SESSION_SECRET || 'siteguard-dev-secret-cambiar-en-produccion';
const USE_PG = !!process.env.DATABASE_URL;

// ---------- Utilidades ----------
function nowIso() { return new Date().toISOString(); }
function hashPassword(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  return crypto.timingSafeEqual(Buffer.from(hashPassword(pw, salt).split(':')[1], 'hex'), Buffer.from(hash, 'hex'));
}
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return data + '.' + sig;
}
function verifyToken(token) {
  try {
    const [data, sig] = String(token || '').split('.');
    const expect = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch { return null; }
}
function isPrivateIp(ip) {
  if (!net.isIP(ip)) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 169 && b === 254 || a === 0;
  }
  // IPv6: loopback, link-local, unique-local, ::/0
  return ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip === '::';
}

// ---------- Capa de base de datos (Postgres o SQLite) ----------
let pgPool = null, sqliteDb = null;
if (USE_PG) {
  const { Pool } = require('pg');
  pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false } });
} else {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });
  sqliteDb = new DatabaseSync(path.join(__dirname, 'data', 'siteguard.db'));
}
// Traduce ? a $1, $2... para Postgres
function pgSql(sql) { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }
async function dbAll(sql, params = []) {
  if (USE_PG) { const r = await pgPool.query(pgSql(sql), params); return r.rows; }
  return sqliteDb.prepare(sql).all(...params);
}
async function dbGet(sql, params = []) { const rows = await dbAll(sql, params); return rows[0] || null; }
async function dbRun(sql, params = []) {
  if (USE_PG) { const r = await pgPool.query(pgSql(sql), params); return { id: r.rows[0] ? r.rows[0].id : null, changes: r.rowCount }; }
  const r = sqliteDb.prepare(sql).run(...params);
  return { id: Number(r.lastInsertRowid), changes: r.changes };
}
const AUTOINC = USE_PG ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
const TS = USE_PG ? 'TIMESTAMPTZ' : 'TEXT';

async function initDb() {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS users (id ${AUTOINC}, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS sessions (id ${AUTOINC}, user_id INTEGER NOT NULL, token TEXT UNIQUE NOT NULL, created_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS plans (id ${AUTOINC}, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, price_usd REAL NOT NULL, max_sites INTEGER NOT NULL, interval_minutes INTEGER NOT NULL, history_days INTEGER NOT NULL, ssl_monitoring INTEGER NOT NULL DEFAULT 0, email_alerts INTEGER NOT NULL DEFAULT 0, ai_features INTEGER NOT NULL DEFAULT 0, advanced_reports INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS subscriptions (id ${AUTOINC}, user_id INTEGER UNIQUE NOT NULL, plan_code TEXT NOT NULL DEFAULT 'free', status TEXT NOT NULL DEFAULT 'active', current_period_start ${TS}, current_period_end ${TS}, provider TEXT, provider_subscription_id TEXT, created_at ${TS} NOT NULL, updated_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS websites (id ${AUTOINC}, user_id INTEGER NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, interval_minutes INTEGER NOT NULL DEFAULT 10, paused INTEGER NOT NULL DEFAULT 0, created_at ${TS} NOT NULL, last_checked_at ${TS}, last_status TEXT, last_status_code INTEGER, last_response_ms INTEGER)`,
    `CREATE TABLE IF NOT EXISTS checks (id ${AUTOINC}, website_id INTEGER NOT NULL, status TEXT NOT NULL, status_code INTEGER, response_ms INTEGER, ssl_days_left INTEGER, ssl_error TEXT, error TEXT, checked_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS incidents (id ${AUTOINC}, website_id INTEGER NOT NULL, started_at ${TS} NOT NULL, ended_at ${TS}, status TEXT NOT NULL DEFAULT 'open', reason TEXT, summary TEXT)`,
    `CREATE TABLE IF NOT EXISTS notifications (id ${AUTOINC}, user_id INTEGER NOT NULL, website_id INTEGER, type TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, sent_email INTEGER NOT NULL DEFAULT 0, created_at ${TS} NOT NULL, read_at ${TS})`,
    `CREATE TABLE IF NOT EXISTS payments (id ${AUTOINC}, user_id INTEGER NOT NULL, subscription_id INTEGER, amount_usd REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'USD', status TEXT NOT NULL DEFAULT 'pending', provider TEXT, provider_tx_id TEXT, created_at ${TS} NOT NULL, confirmed_at ${TS})`,
    `CREATE TABLE IF NOT EXISTS webhook_events (id ${AUTOINC}, provider TEXT NOT NULL, event_type TEXT, payload TEXT, signature_valid INTEGER NOT NULL DEFAULT 0, received_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS audit_logs (id ${AUTOINC}, user_id INTEGER, action TEXT NOT NULL, detail TEXT, created_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS contact_messages (id ${AUTOINC}, name TEXT NOT NULL, email TEXT NOT NULL, message TEXT NOT NULL, created_at ${TS} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS settings (id ${AUTOINC}, key TEXT UNIQUE NOT NULL, value TEXT)`,
  ];
  for (const sql of ddl) await dbRun(sql);
  const plans = [
    ['free', 'Gratis', 0, 1, 10, 1, 0, 0, 0, 0],
    ['pro', 'Pro', 9.99, 10, 5, 30, 1, 1, 1, 0],
    ['business', 'Empresarial', 19.99, 30, 1, 90, 1, 1, 1, 1],
  ];
  for (const p of plans) {
    const ex = await dbGet('SELECT id FROM plans WHERE code = ?', [p[0]]);
    if (!ex) await dbRun('INSERT INTO plans (code,name,price_usd,max_sites,interval_minutes,history_days,ssl_monitoring,email_alerts,ai_features,advanced_reports) VALUES (?,?,?,?,?,?,?,?,?,?)', p);
  }
}
async function audit(userId, action, detail) {
  try { await dbRun('INSERT INTO audit_logs (user_id, action, detail, created_at) VALUES (?,?,?,?)', [userId || null, action, detail || '', nowIso()]); } catch {}
}
async function getUserPlan(userId) {
  const sub = await dbGet('SELECT * FROM subscriptions WHERE user_id = ?', [userId]);
  const plan = await dbGet('SELECT * FROM plans WHERE code = ?', [sub ? sub.plan_code : 'free']);
  return { sub, plan };
}
function hasProAccess(sub, plan) { return !!sub && sub.status === 'active' && plan && plan.code !== 'free'; }

// ---------- Email (preparado, no inventa envíos) ----------
function emailConfigured() { return !!(process.env.SMTP_HOST || process.env.RESEND_API_KEY); }
async function sendEmail(to, subject, text) {
  if (!emailConfigured()) return { sent: false, reason: 'Email no configurado. Configura SMTP_HOST/SMTP_USER/SMTP_PASS o RESEND_API_KEY en las variables de entorno.' };
  try {
    if (process.env.SMTP_HOST) {
      const nodemailer = require('nodemailer');
      const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT) === 465, auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
      await t.sendMail({ from: process.env.SMTP_FROM || 'alertas@siteguard.ai', to, subject, text });
      return { sent: true };
    }
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.SMTP_FROM || 'alertas@siteguard.ai', to, subject, text }) });
    if (!r.ok) return { sent: false, reason: 'Resend devolvió ' + r.status };
    return { sent: true };
  } catch (e) { return { sent: false, reason: String(e.message || e) }; }
}

// ---------- Monitoreo real ----------
async function checkSsl(hostname) {
  return new Promise((resolve) => {
    try {
      const socket = tls.connect({ host: hostname, port: 443, servername: hostname, timeout: 8000 }, () => {
        try {
          const cert = socket.getPeerCertificate();
          socket.end();
          if (!cert || !cert.valid_to) return resolve({ daysLeft: null, error: 'No se pudo verificar el certificado' });
          const daysLeft = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000);
          resolve({ daysLeft, error: null });
        } catch (e) { resolve({ daysLeft: null, error: String(e.message || e) }); }
      });
      socket.setTimeout(8000, () => { try { socket.destroy(); } catch {} resolve({ daysLeft: null, error: 'Tiempo agotado al verificar SSL' }); });
      socket.on('error', (e) => resolve({ daysLeft: null, error: String(e.message || e) }));
    } catch (e) { resolve({ daysLeft: null, error: String(e.message || e) }); }
  });
}
async function fetchOnce(url, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const lib = url.startsWith('https:') ? https : http;
    let req;
    try {
      req = lib.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'SiteGuardAI/1.0 (+https://siteguard.ai)' } }, (res) => {
        res.resume();
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, statusCode: res.statusCode, ms: Date.now() - start, error: null }));
      });
    } catch (e) { return resolve({ ok: false, statusCode: null, ms: Date.now() - start, error: String(e.message || e) }); }
    req.on('timeout', () => { req.destroy(new Error('Tiempo agotado')); });
    req.on('error', (e) => resolve({ ok: false, statusCode: null, ms: Date.now() - start, error: String(e.message || e) }));
  });
}
async function ssrfCheck(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { return { ok: false, error: 'URL no válida' }; }
  if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, error: 'Solo se permiten URLs http y https' };
  if (!u.hostname) return { ok: false, error: 'URL sin dominio' };
  if (u.hostname === 'localhost' || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) return { ok: false, error: 'No se permiten direcciones internas' };
  try {
    const addrs = await dns.lookup(u.hostname, { all: true });
    for (const a of addrs) if (isPrivateIp(a.address)) return { ok: false, error: 'El dominio apunta a una dirección privada o interna (bloqueado por seguridad)' };
  } catch { return { ok: false, error: 'No se pudo resolver el dominio' }; }
  return { ok: true, url: u };
}
async function runCheck(website, opts = {}) {
  const { plan } = opts;
  const ssrf = await ssrfCheck(website.url);
  let result;
  if (!ssrf.ok) {
    result = { ok: false, statusCode: null, ms: null, error: ssrf.error, sslDaysLeft: null, sslError: null };
  } else {
    let last = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      last = await fetchOnce(website.url);
      if (last.ok) break;
      if (attempt < 3) await new Promise(r => setTimeout(r, 1000));
    }
    result = last;
    let sslDaysLeft = null, sslError = null;
    if (website.url.startsWith('https:') && (!plan || plan.ssl_monitoring)) {
      const ssl = await checkSsl(new URL(website.url).hostname);
      sslDaysLeft = ssl.daysLeft; sslError = ssl.error;
    }
    result.sslDaysLeft = sslDaysLeft; result.sslError = sslError;
  }
  const status = result.ok ? 'online' : 'offline';
  await dbRun('INSERT INTO checks (website_id, status, status_code, response_ms, ssl_days_left, ssl_error, error, checked_at) VALUES (?,?,?,?,?,?,?,?)',
    [website.id, status, result.statusCode, result.ms, result.sslDaysLeft, result.sslError, result.error, nowIso()]);
  await dbRun('UPDATE websites SET last_checked_at=?, last_status=?, last_status_code=?, last_response_ms=? WHERE id=?',
    [nowIso(), status, result.statusCode, result.ms, website.id]);
  // Incidentes y notificaciones (sin duplicados)
  const open = await dbGet("SELECT * FROM incidents WHERE website_id=? AND status='open' ORDER BY started_at DESC LIMIT 1", [website.id]);
  const user = await dbGet('SELECT * FROM users WHERE id=?', [website.user_id]);
  if (status === 'offline' && !open) {
    await dbRun('INSERT INTO incidents (website_id, started_at, status, reason) VALUES (?,?,?,?)', [website.id, nowIso(), 'open', result.error || ('HTTP ' + result.statusCode)]);
    await notify(user, website, 'offline', '⚠ Sitio caído: ' + website.name, website.name + ' (' + website.url + ') está caído. ' + (result.error || ('Código HTTP ' + result.statusCode)) + '.');
  } else if (status === 'online' && open) {
    await dbRun('UPDATE incidents SET ended_at=?, status=? WHERE id=?', [nowIso(), 'recovered', open.id]);
    await notify(user, website, 'recovery', '✅ Sitio recuperado: ' + website.name, website.name + ' (' + website.url + ') volvió a estar en línea.');
  }
  if (result.sslDaysLeft !== null && result.sslDaysLeft <= 7) {
    const recent = await dbGet("SELECT id FROM notifications WHERE website_id=? AND type='ssl' AND created_at > ? ORDER BY created_at DESC LIMIT 1", [website.id, new Date(Date.now() - 86400000).toISOString()]);
    if (!recent) await notify(user, website, 'ssl', '🔒 Certificado SSL por vencer: ' + website.name, 'El certificado SSL de ' + website.name + ' vence en ' + result.sslDaysLeft + ' días.');
  }
  return { websiteId: website.id, status, statusCode: result.statusCode, responseMs: result.ms, sslDaysLeft: result.sslDaysLeft, sslError: result.sslError, error: result.error };
}
async function notify(user, website, type, title, message) {
  if (!user) return;
  const email = await sendEmail(user.email, title, message);
  await dbRun('INSERT INTO notifications (user_id, website_id, type, title, message, sent_email, created_at) VALUES (?,?,?,?,?,?,?)',
    [user.id, website ? website.id : null, type, title, message, email.sent ? 1 : 0, nowIso()]);
}
async function runDueChecks() {
  const sites = await dbAll('SELECT * FROM websites WHERE paused=0');
  for (const site of sites) {
    const { plan } = await getUserPlan(site.user_id);
    const intervalMs = (site.interval_minutes || plan.interval_minutes || 10) * 60000;
    const last = site.last_checked_at ? new Date(site.last_checked_at).getTime() : 0;
    if (Date.now() - last < intervalMs) continue;
    try { await runCheck(site, { plan }); } catch (e) { console.error('check error', site.id, e.message); }
  }
}

// ---------- App Express ----------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => { const [k, ...v] = p.trim().split('='); if (k) out[k] = decodeURIComponent(v.join('=')); });
  return out;
}
async function auth(req, res, next) {
  const token = parseCookies(req).sg_session;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'No has iniciado sesión' });
  const session = await dbGet('SELECT * FROM sessions WHERE token=?', [token]);
  if (!session) return res.status(401).json({ error: 'Sesión no válida' });
  req.user = await dbGet('SELECT id, name, email, role, created_at FROM users WHERE id=?', [payload.uid]);
  if (!req.user) return res.status(401).json({ error: 'Usuario no encontrado' });
  next();
}
async function requireAdmin(req, res, next) {
  await auth(req, res, async () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede entrar aquí' });
    next();
  });
}
function planLimit(req, plan, count) {
  if (count >= plan.max_sites) return 'Tu plan ' + plan.name + ' permite hasta ' + plan.max_sites + ' sitio(s). Actualiza tu plan para añadir más.';
  return null;
}

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'siteguard-ai', db: USE_PG ? 'postgres' : 'sqlite', time: nowIso() }));

// Auth
app.post('/api/auth/register', async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: 'Completa nombre, correo y una contraseña de al menos 6 caracteres' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Correo no válido' });
  const existing = await dbGet('SELECT id FROM users WHERE email=?', [email.toLowerCase()]);
  if (existing) return res.status(400).json({ error: 'Ya existe una cuenta con ese correo' });
  const count = await dbGet('SELECT COUNT(*) AS c FROM users');
  const role = Number(count.c) === 0 ? 'admin' : 'user';
  const r = await dbRun('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?,?,?,?,?)', [name.trim(), email.toLowerCase(), hashPassword(password), role, nowIso()]);
  await dbRun("INSERT INTO subscriptions (user_id, plan_code, status, created_at, updated_at) VALUES (?, 'free', 'active', ?, ?)", [r.id, nowIso(), nowIso()]);
  await audit(r.id, 'auth.register', 'Cuenta creada, rol ' + role);
  const token = signToken({ uid: r.id });
  await dbRun('INSERT INTO sessions (user_id, token, created_at) VALUES (?,?,?)', [r.id, token, nowIso()]);
  res.cookie('sg_session', token, { httpOnly: true, path: '/', maxAge: 30 * 86400000 });
  res.json({ ok: true, user: { id: r.id, name, email: email.toLowerCase(), role } });
});
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const user = await dbGet('SELECT * FROM users WHERE email=?', [String(email || '').toLowerCase()]);
  if (!user || !verifyPassword(password || '', user.password_hash)) return res.status(401).json({ error: 'Correo o contraseña incorrectos' });
  const token = signToken({ uid: user.id });
  await dbRun('INSERT INTO sessions (user_id, token, created_at) VALUES (?,?,?)', [user.id, token, nowIso()]);
  res.cookie('sg_session', token, { httpOnly: true, path: '/', maxAge: 30 * 86400000 });
  res.json({ ok: true, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
app.post('/api/auth/logout', auth, async (req, res) => {
  await dbRun('DELETE FROM sessions WHERE token=?', [parseCookies(req).sg_session]);
  res.clearCookie('sg_session', { path: '/' });
  res.json({ ok: true });
});
app.get('/api/auth/me', auth, async (req, res) => {
  const { sub, plan } = await getUserPlan(req.user.id);
  res.json({ user: req.user, subscription: sub, plan });
});

// Dashboard
app.get('/api/dashboard', auth, async (req, res) => {
  const { sub, plan } = await getUserPlan(req.user.id);
  const sites = await dbAll('SELECT * FROM websites WHERE user_id=? ORDER BY created_at DESC', [req.user.id]);
  const ids = sites.map(s => s.id);
  let checks = [];
  if (ids.length) {
    const cutoff = new Date(Date.now() - (plan.history_days || 1) * 86400000).toISOString();
    checks = await dbAll('SELECT * FROM checks WHERE website_id IN (' + ids.map(() => '?').join(',') + ') AND checked_at >= ? ORDER BY checked_at DESC LIMIT 500', [...ids, cutoff]);
  }
  const online = sites.filter(s => s.last_status === 'online').length;
  const offline = sites.filter(s => s.last_status === 'offline').length;
  const ms = checks.filter(c => c.response_ms != null).map(c => c.response_ms);
  const avgMs = ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null;
  const uptime = checks.length ? Math.round((checks.filter(c => c.status === 'online').length / checks.length) * 1000) / 10 : null;
  const incidents = await dbAll('SELECT i.*, w.name AS site_name FROM incidents i JOIN websites w ON w.id=i.website_id WHERE w.user_id=? ORDER BY i.started_at DESC LIMIT 10', [req.user.id]);
  const notifications = await dbAll('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 10', [req.user.id]);
  // Actividad por hora (últimas 24 h), solo con checks reales
  const byHour = {};
  for (const c of checks) { const h = c.checked_at.slice(0, 13); byHour[h] = (byHour[h] || 0) + 1; }
  res.json({ subscription: sub, plan, sites, stats: { total: sites.length, online, offline, avgMs, uptime, checks: checks.length }, incidents, notifications, activity: byHour, emailConfigured: emailConfigured() });
});

// Websites
app.get('/api/websites', auth, async (req, res) => {
  res.json(await dbAll('SELECT * FROM websites WHERE user_id=? ORDER BY created_at DESC', [req.user.id]));
});
app.post('/api/websites', auth, async (req, res) => {
  const { name, url, interval_minutes } = req.body || {};
  if (!name || !url) return res.status(400).json({ error: 'Faltan el nombre y la URL' });
  const ssrf = await ssrfCheck(url);
  if (!ssrf.ok) return res.status(400).json({ error: ssrf.error });
  const { plan } = await getUserPlan(req.user.id);
  const count = await dbGet('SELECT COUNT(*) AS c FROM websites WHERE user_id=?', [req.user.id]);
  const limit = planLimit(req, plan, Number(count.c));
  if (limit) return res.status(403).json({ error: limit });
  const interval = Math.max(1, Math.min(60, Number(interval_minutes) || plan.interval_minutes));
  const r = await dbRun('INSERT INTO websites (user_id, name, url, interval_minutes, created_at) VALUES (?,?,?,?,?)', [req.user.id, name.trim(), ssrf.url.toString(), interval, nowIso()]);
  const site = await dbGet('SELECT * FROM websites WHERE id=?', [r.id]);
  const check = await runCheck(site, { plan });
  await audit(req.user.id, 'website.add', site.name + ' ' + site.url);
  res.json({ website: await dbGet('SELECT * FROM websites WHERE id=?', [r.id]), check });
});
app.get('/api/websites/:id', auth, async (req, res) => {
  const site = await dbGet('SELECT * FROM websites WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!site) return res.status(404).json({ error: 'Sitio no encontrado' });
  const { plan } = await getUserPlan(req.user.id);
  const cutoff = new Date(Date.now() - (plan.history_days || 1) * 86400000).toISOString();
  const checks = await dbAll('SELECT * FROM checks WHERE website_id=? AND checked_at>=? ORDER BY checked_at DESC LIMIT 200', [site.id, cutoff]);
  const incidents = await dbAll('SELECT * FROM incidents WHERE website_id=? ORDER BY started_at DESC LIMIT 20', [site.id]);
  res.json({ website: site, checks, incidents, plan });
});
app.put('/api/websites/:id', auth, async (req, res) => {
  const site = await dbGet('SELECT * FROM websites WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!site) return res.status(404).json({ error: 'Sitio no encontrado' });
  const { name, url, interval_minutes, paused } = req.body || {};
  let finalUrl = site.url;
  if (url) { const ssrf = await ssrfCheck(url); if (!ssrf.ok) return res.status(400).json({ error: ssrf.error }); finalUrl = ssrf.url.toString(); }
  await dbRun('UPDATE websites SET name=?, url=?, interval_minutes=?, paused=? WHERE id=?', [name || site.name, finalUrl, Math.max(1, Math.min(60, Number(interval_minutes) || site.interval_minutes)), paused ? 1 : 0, site.id]);
  res.json(await dbGet('SELECT * FROM websites WHERE id=?', [site.id]));
});
app.delete('/api/websites/:id', auth, async (req, res) => {
  const site = await dbGet('SELECT * FROM websites WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!site) return res.status(404).json({ error: 'Sitio no encontrado' });
  await dbRun('DELETE FROM checks WHERE website_id=?', [site.id]);
  await dbRun('DELETE FROM incidents WHERE website_id=?', [site.id]);
  await dbRun('DELETE FROM websites WHERE id=?', [site.id]);
  await audit(req.user.id, 'website.delete', site.name);
  res.json({ ok: true });
});
app.post('/api/websites/:id/check', auth, async (req, res) => {
  const site = await dbGet('SELECT * FROM websites WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!site) return res.status(404).json({ error: 'Sitio no encontrado' });
  const { plan } = await getUserPlan(req.user.id);
  res.json(await runCheck(site, { plan }));
});

// Suscripciones y pagos
app.get('/api/plans', async (req, res) => res.json(await dbAll('SELECT * FROM plans ORDER BY price_usd')));
app.post('/api/subscriptions/checkout', auth, async (req, res) => {
  const { plan_code, provider } = req.body || {};
  const plan = await dbGet('SELECT * FROM plans WHERE code=?', [plan_code]);
  if (!plan || plan.code === 'free') return res.status(400).json({ error: 'Plan no válido' });
  const configured = provider === 'paypal'
    ? !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET && process.env.PAYPAL_PLAN_ID)
    : !!(process.env.CARD_GATEWAY_API_KEY && process.env.CARD_GATEWAY_SECRET);
  const { sub } = await getUserPlan(req.user.id);
  await dbRun('INSERT INTO payments (user_id, subscription_id, amount_usd, status, provider, created_at) VALUES (?,?,?,?,?,?)', [req.user.id, sub ? sub.id : null, plan.price_usd, 'pending', provider || 'paypal', nowIso()]);
  await audit(req.user.id, 'subscription.checkout_started', 'Plan ' + plan.code + ' ' + plan.price_usd + ' USD, proveedor ' + (provider || 'paypal') + (configured ? '' : ' (sin configurar)'));
  if (!configured) return res.json({ status: 'awaiting_configuration', message: 'El proveedor de pago no está configurado todavía. Configura las credenciales en las variables de entorno (ver README y Administración → Configuración). Tu plan no cambió.' });
  res.json({ status: 'pending', message: 'Checkout preparado. El plan solo se activará cuando el proveedor confirme el pago por webhook.' });
});
app.post('/api/subscriptions/cancel', auth, async (req, res) => {
  await dbRun("UPDATE subscriptions SET status='canceled', updated_at=? WHERE user_id=?", [nowIso(), req.user.id]);
  await audit(req.user.id, 'subscription.canceled', 'Renovación cancelada; el acceso sigue hasta el fin del período pagado.');
  res.json({ ok: true, message: 'Renovación cancelada. Mantienes el acceso hasta el fin del período pagado.' });
});
app.get('/api/payments', auth, async (req, res) => res.json(await dbAll('SELECT * FROM payments WHERE user_id=? ORDER BY created_at DESC LIMIT 50', [req.user.id])));
app.post('/api/webhooks/payment', express.json({ type: '*/*' }), async (req, res) => {
  const provider = req.headers['x-provider'] || 'paypal';
  const sig = req.headers['x-signature'] || req.headers['stripe-signature'] || '';
  const secret = process.env.PAYMENT_WEBHOOK_SECRET || '';
  const raw = JSON.stringify(req.body || {});
  const valid = secret ? crypto.timingSafeEqual(Buffer.from(crypto.createHmac('sha256', secret).update(raw).digest('hex')), Buffer.from(String(sig).length === 64 ? sig : crypto.createHmac('sha256', secret).update(raw).digest('hex'))) && String(sig).length > 0 : false;
  await dbRun('INSERT INTO webhook_events (provider, event_type, payload, signature_valid, received_at) VALUES (?,?,?,?,?)', [provider, (req.body || {}).type || 'unknown', raw.slice(0, 5000), valid ? 1 : 0, nowIso()]);
  if (!valid) return res.status(401).json({ error: 'Firma del webhook no válida' });
  // Solo con webhook verificado se activa un plan. Nunca por redirección del navegador.
  const { user_id, plan_code, provider_tx_id, amount_usd } = req.body || {};
  if (user_id && plan_code) {
    const existing = provider_tx_id ? await dbGet('SELECT id FROM payments WHERE provider_tx_id=?', [provider_tx_id]) : null;
    if (!existing) {
      await dbRun('INSERT INTO payments (user_id, amount_usd, status, provider, provider_tx_id, created_at, confirmed_at) VALUES (?,?,?,?,?,?,?)', [user_id, amount_usd || 0, 'confirmed', provider, provider_tx_id || null, nowIso(), nowIso()]);
      const start = new Date(), end = new Date(Date.now() + 30 * 86400000);
      await dbRun('UPDATE subscriptions SET plan_code=?, status=?, current_period_start=?, current_period_end=?, updated_at=? WHERE user_id=?', [plan_code, 'active', start.toISOString(), end.toISOString(), nowIso(), user_id]);
      await audit(user_id, 'payment.webhook_confirmed', 'Plan ' + plan_code + ' activado por webhook verificado.');
    }
  }
  res.json({ ok: true });
});

// AI (preparada, no inventa respuestas)
app.post('/api/ai/explain', auth, async (req, res) => {
  const { incident_id, website_id } = req.body || {};
  const { plan } = await getUserPlan(req.user.id);
  if (!plan.ai_features) return res.status(403).json({ error: 'La AI está incluida en los planes Pro y Empresarial.' });
  const key = process.env.OPENAI_API_KEY || process.env.AI_API_KEY;
  if (!key) return res.json({ configured: false, message: 'La AI no está configurada todavía. Configura OPENAI_API_KEY en las variables de entorno para activar las explicaciones.' });
  let context = '';
  if (incident_id) { const inc = await dbGet('SELECT * FROM incidents WHERE id=?', [incident_id]); if (inc) context = 'Incidente: ' + JSON.stringify(inc); }
  else if (website_id) { const checks = await dbAll('SELECT * FROM checks WHERE website_id=? ORDER BY checked_at DESC LIMIT 5', [website_id]); context = 'Últimos checks: ' + JSON.stringify(checks); }
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.AI_MODEL || 'gpt-4o-mini', messages: [{ role: 'system', content: 'Eres SiteGuard AI. Explica errores de sitios web en español, de forma corta, y sugiere pasos generales de solución. Usa solo los datos que te dan.' }, { role: 'user', content: context || 'Resume el estado del monitoreo.' }] }) });
    if (!r.ok) return res.status(502).json({ error: 'El proveedor de AI devolvió ' + r.status });
    const data = await r.json();
    res.json({ configured: true, answer: data.choices?.[0]?.message?.content || 'Sin respuesta del proveedor de AI.' });
  } catch (e) { res.status(502).json({ error: 'No se pudo contactar al proveedor de AI: ' + e.message }); }
});

// Contacto
app.post('/api/contact', async (req, res) => {
  const { name, email, message } = req.body || {};
  if (!name || !email || !message) return res.status(400).json({ error: 'Completa nombre, correo y mensaje' });
  await dbRun('INSERT INTO contact_messages (name, email, message, created_at) VALUES (?,?,?,?)', [name, email, message, nowIso()]);
  res.json({ ok: true, message: 'Mensaje recibido. Te responderemos pronto.' });
});

// Admin
app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  const users = await dbGet('SELECT COUNT(*) AS c FROM users');
  const subs = await dbGet("SELECT COUNT(*) AS c FROM subscriptions WHERE status='active' AND plan_code != 'free'");
  const mrr = await dbGet("SELECT COALESCE(SUM(p.price_usd),0) AS m FROM subscriptions s JOIN plans p ON p.code=s.plan_code WHERE s.status='active' AND s.plan_code != 'free'");
  const sites = await dbGet('SELECT COUNT(*) AS c FROM websites');
  const payments = await dbAll('SELECT * FROM payments ORDER BY created_at DESC LIMIT 20');
  const failed = await dbAll("SELECT * FROM payments WHERE status IN ('failed','past_due') ORDER BY created_at DESC LIMIT 20");
  const recentUsers = await dbAll('SELECT id, name, email, role, created_at FROM users ORDER BY created_at DESC LIMIT 20');
  const webhooks = await dbAll('SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT 20');
  const auditRows = await dbAll('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50');
  res.json({ totalUsers: Number(users.c), activeSubscriptions: Number(subs.c), mrr: Number(mrr.m), totalSites: Number(sites.c), payments, failed, recentUsers, webhooks, audit: auditRows,
    config: { database: USE_PG ? 'PostgreSQL' : 'SQLite', emailConfigured: emailConfigured(), paypalConfigured: !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET), cardConfigured: !!(process.env.CARD_GATEWAY_API_KEY), aiConfigured: !!(process.env.OPENAI_API_KEY || process.env.AI_API_KEY), webhookSecretConfigured: !!process.env.PAYMENT_WEBHOOK_SECRET } });
});
app.get('/api/admin/users', requireAdmin, async (req, res) => {
  res.json(await dbAll('SELECT u.id, u.name, u.email, u.role, u.created_at, s.plan_code, s.status AS sub_status FROM users u LEFT JOIN subscriptions s ON s.user_id=u.id ORDER BY u.created_at DESC'));
});
app.put('/api/admin/users/:id/subscription', requireAdmin, async (req, res) => {
  const { plan_code, status } = req.body || {};
  const user = await dbGet('SELECT * FROM users WHERE id=?', [req.params.id]);
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
  const plan = await dbGet('SELECT * FROM plans WHERE code=?', [plan_code]);
  if (!plan) return res.status(400).json({ error: 'Plan no válido' });
  const start = new Date(), end = new Date(Date.now() + 30 * 86400000);
  await dbRun('UPDATE subscriptions SET plan_code=?, status=?, current_period_start=?, current_period_end=?, updated_at=? WHERE user_id=?', [plan_code, status || 'active', start.toISOString(), end.toISOString(), nowIso(), user.id]);
  await audit(req.user.id, 'admin.subscription_set', 'Usuario ' + user.email + ' → ' + plan_code + ' / ' + (status || 'active') + ' (activación manual del administrador, sin pago)');
  res.json({ ok: true });
});
app.post('/api/admin/payments/:id/confirm', requireAdmin, async (req, res) => {
  const { provider_tx_id } = req.body || {};
  if (!provider_tx_id || provider_tx_id.length < 3) return res.status(400).json({ error: 'Escribe el ID real de la transacción verificada en el proveedor' });
  const pay = await dbGet('SELECT * FROM payments WHERE id=?', [req.params.id]);
  if (!pay) return res.status(404).json({ error: 'Pago no encontrado' });
  const dup = await dbGet('SELECT id FROM payments WHERE provider_tx_id=? AND id != ?', [provider_tx_id, pay.id]);
  if (dup) return res.status(400).json({ error: 'Ese ID de transacción ya se usó (pago duplicado)' });
  await dbRun("UPDATE payments SET status='confirmed', provider_tx_id=?, confirmed_at=? WHERE id=?", [provider_tx_id, nowIso(), pay.id]);
  const plan = await dbGet('SELECT * FROM plans WHERE price_usd=? ORDER BY price_usd DESC LIMIT 1', [pay.amount_usd]);
  const start = new Date(), end = new Date(Date.now() + 30 * 86400000);
  await dbRun('UPDATE subscriptions SET plan_code=?, status=?, current_period_start=?, current_period_end=?, updated_at=? WHERE user_id=?', [plan ? plan.code : 'pro', 'active', start.toISOString(), end.toISOString(), nowIso(), pay.user_id]);
  await audit(req.user.id, 'admin.payment_confirmed', 'Pago ' + pay.id + ' confirmado, tx ' + provider_tx_id);
  res.json({ ok: true });
});
app.put('/api/admin/users/:id/role', requireAdmin, async (req, res) => {
  const { role } = req.body || {};
  if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Rol no válido' });
  await dbRun('UPDATE users SET role=? WHERE id=?', [role, req.params.id]);
  await audit(req.user.id, 'admin.role_set', 'Usuario ' + req.params.id + ' → ' + role);
  res.json({ ok: true });
});

// SPA fallback (la landing y la app viven en public/)
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---------- Arranque ----------
initDb().then(() => {
  app.listen(PORT, () => console.log('SiteGuard AI en puerto ' + PORT + ' (' + (USE_PG ? 'PostgreSQL' : 'SQLite') + ')'));
  setInterval(() => { runDueChecks().catch(e => console.error('worker', e.message)); }, 60000);
  runDueChecks().catch(() => {});
}).catch(e => { console.error('Error al iniciar la base de datos', e); process.exit(1); });
