const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const STORE = path.join(ROOT, 'work', 'portal-data.json');
const STARTER_CATALOG = path.join(ROOT, 'outputs', 'uk-shop-sourcing-catalog.csv');
const SESSIONS = new Map();

function initialStore() {
  let records = [];
  try { records = normalizedRecords(fs.readFileSync(STARTER_CATALOG, 'utf8'), 'uk-shop-sourcing-catalog.csv'); } catch { /* starter file is optional */ }
  return { admin: null, records, createdAt: new Date().toISOString() };
}
function loadStore() {
  try { return JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { return initialStore(); }
}
function saveStore(data) {
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify(data, null, 2));
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => {
    if (err) reject(err); else resolve({ salt, hash: key.toString('hex') });
  }));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 6_000_000) { reject(new Error('File is too large (max 6 MB).')); req.destroy(); } });
    req.on('end', () => resolve(body)); req.on('error', reject);
  });
}
function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}
function sessionUser(req) {
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map(v => v.trim().split('=')));
  return SESSIONS.get(cookies.portal_session);
}
function requireAdmin(req, res) {
  if (!sessionUser(req)) { json(res, 401, { error: 'Please sign in first.' }); return false; }
  return true;
}
function parseDelimited(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return [];
  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const split = line => {
    const values = []; let current = ''; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (quoted && line[i + 1] === '"') { current += '"'; i++; } else quoted = !quoted; }
      else if (ch === delimiter && !quoted) { values.push(current.trim()); current = ''; }
      else current += ch;
    }
    values.push(current.trim()); return values;
  };
  const headers = split(lines[0]).map((h, i) => h || `column_${i + 1}`);
  return lines.slice(1).map(line => Object.fromEntries(headers.map((header, i) => [header, split(line)[i] || ''])));
}
function normalizedRecords(content, filename) {
  let items;
  if (filename.toLowerCase().endsWith('.json')) {
    const parsed = JSON.parse(content); items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.records) ? parsed.records : [parsed]);
  } else items = parseDelimited(content);
  return items.filter(item => item && typeof item === 'object').map(item => ({
    id: crypto.randomUUID(), data: Object.fromEntries(Object.entries(item).map(([k, v]) => [String(k).trim(), String(v ?? '').trim()])),
    source: filename, uploadedAt: new Date().toISOString()
  }));
}
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/status' && req.method === 'GET') { const db = loadStore(); return json(res, 200, { configured: !!db.admin, signedIn: !!sessionUser(req), recordCount: db.records.length }); }
    if (url.pathname === '/api/setup' && req.method === 'POST') {
      const db = loadStore(); if (db.admin) return json(res, 409, { error: 'An administrator already exists.' });
      const { email, password } = JSON.parse(await readBody(req));
      if (!/^\S+@\S+\.\S+$/.test(email || '') || (password || '').length < 10) return json(res, 400, { error: 'Use a valid email and a password of at least 10 characters.' });
      db.admin = { email: email.toLowerCase(), ...(await hashPassword(password)) }; saveStore(db); return json(res, 201, { ok: true });
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const db = loadStore(); const { email, password } = JSON.parse(await readBody(req));
      if (!db.admin || db.admin.email !== String(email).toLowerCase()) return json(res, 401, { error: 'Email or password is incorrect.' });
      const candidate = await hashPassword(password, db.admin.salt);
      if (!crypto.timingSafeEqual(Buffer.from(candidate.hash, 'hex'), Buffer.from(db.admin.hash, 'hex'))) return json(res, 401, { error: 'Email or password is incorrect.' });
      const token = crypto.randomBytes(32).toString('hex'); SESSIONS.set(token, db.admin.email);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `portal_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800` }); return res.end(JSON.stringify({ ok: true }));
    }
    if (url.pathname === '/api/logout' && req.method === 'POST') { const token = (req.headers.cookie || '').match(/portal_session=([^;]+)/)?.[1]; if (token) SESSIONS.delete(token); res.writeHead(200, { 'Set-Cookie': 'portal_session=; HttpOnly; Path=/; Max-Age=0' }); return res.end(); }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return; const { filename, content } = JSON.parse(await readBody(req));
      if (!/\.(csv|tsv|json)$/i.test(filename || '')) return json(res, 400, { error: 'Upload a CSV, TSV, or JSON file.' });
      const rows = normalizedRecords(content, filename); if (!rows.length) return json(res, 400, { error: 'No usable records were found.' });
      const db = loadStore(); db.records.unshift(...rows); saveStore(db); return json(res, 201, { ok: true, count: rows.length });
    }
    if (url.pathname === '/api/records' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase(); const db = loadStore();
      const found = db.records.filter(record => !q || Object.values(record.data).join(' ').toLowerCase().includes(q)).slice(0, 100);
      return json(res, 200, { records: found, total: found.length });
    }
    if (url.pathname === '/api/clear' && req.method === 'POST') { if (!requireAdmin(req, res)) return; const db = loadStore(); db.records = []; saveStore(db); return json(res, 200, { ok: true }); }
    const file = url.pathname === '/' ? path.join(ROOT, 'public', 'index.html') : path.join(ROOT, 'public', path.normalize(url.pathname).replace(/^[/\\]+/, ''));
    if (!file.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
  } catch (error) { json(res, 400, { error: error.message || 'Something went wrong.' }); }
});
server.listen(PORT, () => console.log(`Portal running at http://localhost:${PORT}`));
