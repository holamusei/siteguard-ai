// SiteGuard AI — frontend (español)
const $ = s => document.querySelector(s);
let me = null, dash = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('Error ' + r.status));
  return data;
}
function show(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  const el = document.getElementById('view-' + view);
  if (el) el.classList.remove('hidden');
  window.scrollTo(0, 0);
  if (view === 'app') loadDashboard();
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function loadPlans() {
  try {
    const plans = await api('/api/plans');
    $('#plans').innerHTML = plans.map(p => `<div class="card"><b>${esc(p.name)}</b><p style="font-size:28px;margin:8px 0">US$${p.price_usd}<span class="muted" style="font-size:14px">/mes</span></p><p>${p.max_sites} sitio(s) · cada ${p.interval_minutes} min · historial ${p.history_days} día(s)</p><p>${p.ssl_monitoring ? '✓ SSL · ' : ''}${p.email_alerts ? '✓ Alertas por correo · ' : ''}${p.ai_features ? '✓ AI' : ''}</p><button class="btn" onclick="show('register')">Elegir ${esc(p.name)}</button></div>`).join('');
  } catch {}
}

$('#registerForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try { await api('/api/auth/register', { method: 'POST', body: { name: f.get('name'), email: f.get('email'), password: f.get('password') } }); show('app'); }
  catch (err) { $('#registerErr').textContent = err.message; }
});
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try { await api('/api/auth/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } }); show('app'); }
  catch (err) { $('#loginErr').textContent = err.message; }
});
$('#contactForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try { const r = await api('/api/contact', { method: 'POST', body: { name: f.get('name'), email: f.get('email'), message: f.get('message') } }); $('#contactMsg').textContent = r.message; e.target.reset(); }
  catch (err) { $('#contactMsg').textContent = err.message; }
});
$('#addSiteForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try { const r = await api('/api/websites', { method: 'POST', body: { name: f.get('name'), url: f.get('url') } }); $('#addErr').textContent = 'Añadido. Última revisión: ' + r.check.status + (r.check.statusCode ? ' (HTTP ' + r.check.statusCode + ')' : '') + (r.check.responseMs != null ? ' en ' + r.check.responseMs + ' ms' : ''); e.target.reset(); loadDashboard(); }
  catch (err) { $('#addErr').textContent = err.message; }
});

async function loadDashboard() {
  try { me = await api('/api/auth/me'); } catch { show('landing'); return; }
  dash = await api('/api/dashboard');
  $('#hello').textContent = 'Hola, ' + me.user.name;
  $('#planLine').textContent = 'Plan: ' + dash.plan.name + ' · ' + dash.plan.max_sites + ' sitio(s) · cada ' + dash.plan.interval_minutes + ' min · historial ' + dash.plan.history_days + ' día(s)' + (dash.emailConfigured ? '' : ' · Email no configurado todavía');
  const s = dash.stats;
  $('#stats').innerHTML = `<div class="stat"><b>${s.total}</b><span>Sitios</span></div><div class="stat"><b>${s.online}</b><span>En línea</span></div><div class="stat"><b>${s.offline}</b><span>Caídos</span></div><div class="stat"><b>${s.uptime == null ? '—' : s.uptime + '%'}</b><span>Uptime (real)</span></div><div class="stat"><b>${s.avgMs == null ? '—' : s.avgMs + ' ms'}</b><span>Tiempo medio</span></div>`;
  $('#siteList').innerHTML = dash.sites.length ? dash.sites.map(w => `<div class="card"><b>${esc(w.name)}</b> <span class="badge ${w.last_status === 'offline' ? 'down' : ''}">${w.last_status === 'online' ? 'En línea' : w.last_status === 'offline' ? 'Caído' : 'Sin revisiones'}</span><br><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.url)}</a><br><span class="muted">Última revisión: ${w.last_checked_at ? new Date(w.last_checked_at).toLocaleString('es-DO') : '—'} · ${w.last_response_ms != null ? w.last_response_ms + ' ms' : ''} ${w.last_status_code ? '· HTTP ' + w.last_status_code : ''}</span><br><button class="btn ghost" style="color:#0b63e5;border-color:#0b63e5" onclick="detail(${w.id})">Ver detalle</button> <button class="btn ghost" style="color:#0b63e5;border-color:#0b63e5" onclick="checkNow(${w.id})">Revisar ahora</button> <button class="btn ghost" style="color:#0b63e5;border-color:#0b63e5" onclick="togglePause(${w.id},${w.paused ? 0 : 1})">${w.paused ? 'Reanudar' : 'Pausar'}</button> <button class="btn danger" onclick="delSite(${w.id})">Eliminar</button></div>`).join('') : '<p class="muted">Aún no tienes sitios. Añade el primero arriba.</p>';
  $('#incidents').innerHTML = dash.incidents.length ? dash.incidents.map(i => `<p><b>${esc(i.site_name)}</b> — ${i.status === 'open' ? 'Abierto' : 'Recuperado'} · ${new Date(i.started_at).toLocaleString('es-DO')}<br><span class="muted">${esc(i.reason || '')}</span></p>`).join('') : '<p class="muted">Sin incidentes. Eso es buena señal.</p>';
  $('#alerts').innerHTML = dash.notifications.length ? dash.notifications.map(n => `<p><b>${esc(n.title)}</b><br><span class="muted">${esc(n.message)} · ${new Date(n.created_at).toLocaleString('es-DO')}</span></p>`).join('') : '<p class="muted">Sin alertas.</p>';
  const hours = Object.keys(dash.activity).sort().slice(-12);
  $('#activity').innerHTML = hours.length ? hours.map(h => `<p>${h.slice(5)}: ${dash.activity[h]} revisión(es)</p>`).join('') : '<p class="muted">Sin actividad todavía.</p>';
  const pays = await api('/api/payments').catch(() => []);
  $('#billing').innerHTML = `<p>Plan actual: <b>${esc(dash.plan.name)}</b> — US$${dash.plan.price_usd}/mes · Estado: ${esc(dash.subscription.status)}</p><button class="btn" onclick="checkout('pro')">Pasar a Pro US$9.99</button> <button class="btn" onclick="checkout('business')">Pasar a Empresarial US$19.99</button> <button class="btn ghost" style="color:#0b63e5;border-color:#0b63e5" onclick="cancelSub()">Cancelar renovación</button><p class="muted" id="checkoutMsg"></p>`;
  $('#payments').innerHTML = pays.length ? '<table><tr><th>Fecha</th><th>Monto</th><th>Estado</th><th>Proveedor</th></tr>' + pays.map(p => `<tr><td>${new Date(p.created_at).toLocaleDateString('es-DO')}</td><td>US$${p.amount_usd}</td><td>${esc(p.status)}</td><td>${esc(p.provider || '')}</td></tr>`).join('') + '</table>' : '<p class="muted">Sin pagos todavía.</p>';
}
async function detail(id) {
  const d = await api('/api/websites/' + id);
  const w = d.website;
  $('#siteDetail').innerHTML = `<h3>${esc(w.name)}</h3><p><a href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.url)}</a></p><p>Estado: <b>${esc(w.last_status || 'sin revisiones')}</b> · Última revisión: ${w.last_checked_at ? new Date(w.last_checked_at).toLocaleString('es-DO') : '—'}</p><button class="btn" onclick="explain(${w.id})">Explicar con AI</button> <span id="aiOut" class="muted"></span><h4>Historial</h4>` + (d.checks.length ? '<table><tr><th>Fecha</th><th>Estado</th><th>HTTP</th><th>ms</th><th>SSL</th></tr>' + d.checks.slice(0, 20).map(c => `<tr><td>${new Date(c.checked_at).toLocaleString('es-DO')}</td><td>${esc(c.status)}</td><td>${c.status_code ?? ''}</td><td>${c.response_ms ?? ''}</td><td>${c.ssl_days_left != null ? c.ssl_days_left + ' días' : (c.ssl_error || '—')}</td></tr>`).join('') + '</table>' : '<p class="muted">Sin revisiones todavía.</p>');
  window.scrollTo(0, document.getElementById('siteDetail').offsetTop);
}
async function checkNow(id) { await api('/api/websites/' + id + '/check', { method: 'POST' }); loadDashboard(); }
async function togglePause(id, paused) { await api('/api/websites/' + id, { method: 'PUT', body: { paused } }); loadDashboard(); }
async function delSite(id) { if (confirm('¿Eliminar este sitio y su historial?')) { await api('/api/websites/' + id, { method: 'DELETE' }); loadDashboard(); } }
async function checkout(plan) {
  try { const r = await api('/api/subscriptions/checkout', { method: 'POST', body: { plan_code: plan, provider: 'paypal' } }); document.getElementById('checkoutMsg').textContent = r.message; loadDashboard(); }
  catch (e) { document.getElementById('checkoutMsg').textContent = e.message; }
}
async function cancelSub() { const r = await api('/api/subscriptions/cancel', { method: 'POST' }); alert(r.message); loadDashboard(); }
async function explain(websiteId) {
  const out = document.getElementById('aiOut'); out.textContent = 'Consultando AI…';
  try { const r = await api('/api/ai/explain', { method: 'POST', body: { website_id: websiteId } }); out.textContent = r.answer || r.message; }
  catch (e) { out.textContent = e.message; }
}
async function logout() { await api('/api/auth/logout', { method: 'POST' }); show('landing'); }
async function loadAdmin() {
  show('admin');
  try {
    const a = await api('/api/admin/stats');
    $('#adminBody').innerHTML = `<div class="statrow"><div class="stat"><b>${a.totalUsers}</b><span>Usuarios</span></div><div class="stat"><b>${a.activeSubscriptions}</b><span>Suscripciones activas</span></div><div class="stat"><b>US$${a.mrr}</b><span>MRR</span></div><div class="stat"><b>${a.totalSites}</b><span>Sitios</span></div></div>
    <p><b>Configuración:</b> Base de datos ${a.config.database} · Email ${a.config.emailConfigured ? 'configurado' : 'NO configurado'} · PayPal ${a.config.paypalConfigured ? 'configurado' : 'NO configurado'} · Tarjetas ${a.config.cardConfigured ? 'configurado' : 'NO configurado'} · AI ${a.config.aiConfigured ? 'configurado' : 'NO configurado'} · Webhook ${a.config.webhookSecretConfigured ? 'configurado' : 'NO configurado'}</p>
    <h3>Pagos recientes</h3>${a.payments.length ? '<table><tr><th>Fecha</th><th>Usuario</th><th>Monto</th><th>Estado</th></tr>' + a.payments.map(p => `<tr><td>${new Date(p.created_at).toLocaleDateString('es-DO')}</td><td>${p.user_id}</td><td>US$${p.amount_usd}</td><td>${esc(p.status)}</td></tr>`).join('') + '</table>' : '<p class="muted">Sin pagos.</p>'}
    <h3>Usuarios recientes</h3>${a.recentUsers.map(u => `<p>${esc(u.name)} — ${esc(u.email)} (${esc(u.role)})</p>`).join('')}
    <h3>Auditoría</h3>${a.audit.slice(0, 20).map(x => `<p class="muted">${new Date(x.created_at).toLocaleString('es-DO')} — ${esc(x.action)} — ${esc(x.detail || '')}</p>`).join('')}`;
  } catch (e) { $('#adminBody').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
loadPlans();
api('/api/auth/me').then(() => show('app')).catch(() => show('landing'));
