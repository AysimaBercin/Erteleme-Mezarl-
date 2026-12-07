// Erteleme Mezarlığı — Node.js (bağımlılık: pg) + PostgreSQL
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const CATS = ['Spor', 'Dil öğrenme', 'Yan proje', 'Diyet', 'Kitap', 'Ders', 'Hobi', 'Diğer'];
const CAUSES = ['Yarın başlarım', 'Hedef çok büyüktü', 'Plansız başladım', 'Sonuç alamadım', 'Motivasyon kaybı', 'Dizi maratonu', 'Sınav haftası', 'Mükemmeliyetçilik', 'Yeni bir fikir', 'Diğer'];
const KINDS = ['abandoned', 'failed'];
const REACTIONS = { candle: 'candles', flower: 'flowers', metoo: 'metoo' };

// ---------- Depolama: DATABASE_URL varsa PostgreSQL, yoksa bellek (yerel geliştirme) ----------
let store;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const url = process.env.DATABASE_URL;
  const pool = new Pool({ connectionString: url, ssl: /render\.com|neon|supabase/.test(url) ? { rejectUnauthorized: false } : false });
  store = {
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS graves (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, cat TEXT NOT NULL, cause TEXT NOT NULL,
        epitaph TEXT NOT NULL, born DATE, died DATE, buried_by TEXT NOT NULL,
        candles INT NOT NULL DEFAULT 0, flowers INT NOT NULL DEFAULT 0, metoo INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await pool.query(`ALTER TABLE graves ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'abandoned'`);
      await pool.query(`ALTER TABLE graves ADD COLUMN IF NOT EXISTS lesson TEXT NOT NULL DEFAULT ''`);
      await pool.query(`ALTER TABLE graves ADD COLUMN IF NOT EXISTS owner TEXT`);
      await pool.query(`CREATE TABLE IF NOT EXISTS revivals (id TEXT PRIMARY KEY, grave_id TEXT NOT NULL, visitor TEXT NOT NULL,
        step TEXT NOT NULL, done BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_at TIMESTAMPTZ)`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS days TEXT NOT NULL DEFAULT '[]'`);
      await pool.query(`CREATE TABLE IF NOT EXISTS visitors (id TEXT PRIMARY KEY, candles INT NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      // Örnek mezarlar artık eklenmiyor; daha önce eklenmiş olanlar (başlık + yazı birebir aynı, sahibi yok) kaldırılır.
      for (const g of SEED) {
        const old = await pool.query('SELECT id FROM graves WHERE title = $1 AND epitaph = $2 AND owner IS NULL', [g.title, g.epitaph]);
        for (const r of old.rows) { await pool.query('DELETE FROM revivals WHERE grave_id = $1', [r.id]); await pool.query('DELETE FROM graves WHERE id = $1', [r.id]); }
      }
    },
    async list(sort, cat) {
      const order = sort === 'mourned' ? '(candles + flowers + metoo) DESC, created_at DESC' : 'created_at DESC';
      const args = [];
      let where = '';
      if (cat) { where = 'WHERE cat = $1'; args.push(cat); }
      const { rows } = await pool.query(`SELECT g.*, (SELECT count(*) FROM revivals r WHERE r.grave_id = g.id)::int AS revived,
        (SELECT count(*) FROM revivals r WHERE r.grave_id = g.id AND r.done)::int AS revived_done
        FROM graves g ${where.replace('cat', 'g.cat')} ORDER BY ${order} LIMIT 500`, args);
      return rows.map(fromRow);
    },
    async add(g) {
      const { rows } = await pool.query(
        `INSERT INTO graves (id,title,cat,cause,epitaph,born,died,buried_by,candles,flowers,metoo,kind,lesson,owner)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [g.id || crypto.randomUUID(), g.title, g.cat, g.cause, g.epitaph, g.born || null, g.died || null, g.by,
         g.candles || 0, g.flowers || 0, g.metoo || 0, g.kind || 'abandoned', g.lesson || '', g.owner || null]);
      return fromRow(rows[0]);
    },
    async mine(vid) {
      const { rows } = await pool.query(`SELECT * FROM graves WHERE owner = $1 ORDER BY created_at DESC LIMIT 20`, [vid]);
      return rows.map(fromRow);
    },
    async react(id, col) {
      const { rows } = await pool.query(`UPDATE graves SET ${col} = ${col} + 1 WHERE id = $1 RETURNING *`, [id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async me(id) {
      await pool.query(`INSERT INTO visitors (id) VALUES ($1) ON CONFLICT DO NOTHING`, [id]);
      const { rows } = await pool.query(`SELECT candles FROM visitors WHERE id = $1`, [id]);
      return { candles: rows[0].candles };
    },
    async earn(id, n) {
      const { rows } = await pool.query(`INSERT INTO visitors (id, candles) VALUES ($1, 1 + $2)
        ON CONFLICT (id) DO UPDATE SET candles = visitors.candles + $2 RETURNING candles`, [id, n]);
      return { candles: rows[0].candles };
    },
    async spend(id) {
      await this.me(id);
      const { rows } = await pool.query(`UPDATE visitors SET candles = candles - 1 WHERE id = $1 AND candles > 0 RETURNING candles`, [id]);
      return rows[0] ? { candles: rows[0].candles } : null;
    },
    async revive(graveId, vid, step) {
      const g = await pool.query('SELECT id FROM graves WHERE id = $1', [graveId]);
      if (!g.rows[0]) return null;
      const { rows } = await pool.query(`INSERT INTO revivals (id, grave_id, visitor, step) VALUES ($1,$2,$3,$4) RETURNING *`, [crypto.randomUUID(), graveId, vid, step]);
      return revRow(rows[0]);
    },
    async myRevivals(vid) {
      const { rows } = await pool.query(`SELECT r.*, g.title FROM revivals r JOIN graves g ON g.id = r.grave_id WHERE r.visitor = $1 ORDER BY r.created_at DESC LIMIT 50`, [vid]);
      return rows.map(revRow);
    },
    async doneRevival(id, vid) {
      const { rows } = await pool.query(`UPDATE revivals SET done = true, done_at = now() WHERE id = $1 AND visitor = $2 RETURNING *`, [id, vid]);
      return rows[0] ? revRow(rows[0]) : null;
    },
    async toggleDay(id, vid, day) {
      const cur = await pool.query('SELECT days FROM revivals WHERE id = $1 AND visitor = $2', [id, vid]);
      if (!cur.rows[0]) return null;
      let days = []; try { days = JSON.parse(cur.rows[0].days); } catch (e) {}
      days = days.includes(day) ? days.filter(d => d !== day) : [...days, day].sort();
      const { rows } = await pool.query(`UPDATE revivals SET days = $3, done = $4, done_at = CASE WHEN $4 THEN coalesce(done_at, now()) ELSE NULL END
        WHERE id = $1 AND visitor = $2 RETURNING *`, [id, vid, JSON.stringify(days), days.length > 0]);
      return revRow(rows[0]);
    },
    async allForAnalytics() {
      const g = await pool.query('SELECT * FROM graves');
      const r = await pool.query('SELECT grave_id, done FROM revivals');
      return { graves: g.rows.map(fromRow), revs: r.rows.map(x => ({ graveId: x.grave_id, done: x.done })) };
    },
    async stats() {
      const { rows } = await pool.query(`SELECT count(*)::int AS graves, coalesce(sum(candles),0)::int AS candles,
        coalesce(sum(flowers),0)::int AS flowers, coalesce(sum(metoo),0)::int AS metoo FROM graves`);
      const c = await pool.query(`SELECT cause, count(*)::int AS n FROM graves GROUP BY cause ORDER BY n DESC LIMIT 1`);
      const k = await pool.query(`SELECT cat, count(*)::int AS n FROM graves GROUP BY cat ORDER BY n DESC LIMIT 1`);
      const f = await pool.query(`SELECT count(*) FILTER (WHERE kind='failed')::int AS failed, count(*) FILTER (WHERE lesson <> '')::int AS lessons FROM graves`);
      return { ...rows[0], ...f.rows[0], topCause: c.rows[0] || null, topCat: k.rows[0] || null };
    },
  };
} else {
  const mem = []; const vis = new Map(); const revs = [];
  store = {
    async init() {},
    async list(sort, cat) {
      let r = mem.filter(g => !cat || g.cat === cat);
      r.sort(sort === 'mourned' ? (a, b) => (b.candles + b.flowers + b.metoo) - (a.candles + a.flowers + a.metoo) || b.createdAt.localeCompare(a.createdAt)
                                : (a, b) => b.createdAt.localeCompare(a.createdAt));
      return r.slice(0, 500).map(({ owner, ...g }) => ({ ...g, revived: revs.filter(x => x.graveId === g.id).length, revived_done: revs.filter(x => x.graveId === g.id && x.done).length }));
    },
    async add(g) {
      const x = { id: crypto.randomUUID(), title: g.title, cat: g.cat, cause: g.cause, epitaph: g.epitaph, born: g.born || null,
        died: g.died || null, by: g.by, kind: g.kind || 'abandoned', lesson: g.lesson || '', candles: g.candles || 0, flowers: g.flowers || 0, metoo: g.metoo || 0, owner: g.owner || null, createdAt: new Date().toISOString() };
      mem.push(x); const { owner, ...out } = x; return out;
    },
    async mine(vid) { return mem.filter(g => g.owner === vid).reverse().slice(0, 20).map(({ owner, ...g }) => g); },
    async me(id) { if (!vis.has(id)) vis.set(id, 1); return { candles: vis.get(id) }; },
    async earn(id, n) { await this.me(id); vis.set(id, vis.get(id) + n); return { candles: vis.get(id) }; },
    async spend(id) { await this.me(id); if (vis.get(id) < 1) return null; vis.set(id, vis.get(id) - 1); return { candles: vis.get(id) }; },
    async revive(graveId, vid, step) { if (!mem.find(x => x.id === graveId)) return null; const x = { id: crypto.randomUUID(), graveId, visitor: vid, step, done: false, createdAt: new Date().toISOString() }; revs.push(x); return revOut(x); },
    async myRevivals(vid) { return revs.filter(x => x.visitor === vid).reverse().map(x => ({ ...revOut(x), title: (mem.find(g => g.id === x.graveId) || {}).title })); },
    async doneRevival(id, vid) { const x = revs.find(y => y.id === id && y.visitor === vid); if (!x) return null; x.done = true; return revOut(x); },
    async toggleDay(id, vid, day) { const x = revs.find(y => y.id === id && y.visitor === vid); if (!x) return null; x.days = x.days || []; x.days = x.days.includes(day) ? x.days.filter(d => d !== day) : [...x.days, day].sort(); x.done = x.days.length > 0; return revOut(x); },
    async allForAnalytics() { return { graves: mem, revs: revs.map(x => ({ graveId: x.graveId, done: x.done })) }; },
    async react(id, col) { const g = mem.find(x => x.id === id); if (!g) return null; g[col]++; const { owner, ...out } = g; return out; },
    async stats() {
      const sum = k => mem.reduce((s, g) => s + g[k], 0);
      const top = k => { const m = {}; mem.forEach(g => m[g[k]] = (m[g[k]] || 0) + 1); const e = Object.entries(m).sort((a, b) => b[1] - a[1])[0]; return e ? { [k]: e[0], n: e[1] } : null; };
      return { graves: mem.length, failed: mem.filter(g => g.kind === 'failed').length, lessons: mem.filter(g => g.lesson).length, candles: sum('candles'), flowers: sum('flowers'), metoo: sum('metoo'), topCause: top('cause'), topCat: top('cat') };
    },
  };
}

const revOut = x => ({ id: x.id, graveId: x.graveId, step: x.step, done: x.done, days: x.days || [], createdAt: x.createdAt });
const parseDays = v => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const revRow = r => ({ id: r.id, graveId: r.grave_id, step: r.step, done: r.done, days: parseDays(r.days), title: r.title, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at });

// ---------- Analiz ----------
function analytics({ graves, revs }) {
  const count = k => { const m = {}; graves.forEach(g => m[g[k]] = (m[g[k]] || 0) + 1); return Object.entries(m).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n); };
  const life = {}; const shortest = [];
  graves.forEach(g => {
    if (!g.born || !g.died) return;
    const d = Math.max(0, Math.round((new Date(g.died) - new Date(g.born)) / 864e5));
    (life[g.cat] = life[g.cat] || []).push(d); shortest.push({ title: g.title, days: d });
  });
  const avgLife = Object.entries(life).map(([name, a]) => ({ name, days: Math.round(a.reduce((s, x) => s + x, 0) / a.length), n: a.length })).sort((a, b) => a.days - b.days);
  const done = revs.filter(x => x.done).length;
  return { total: graves.length, causes: count('cause'), cats: count('cat'),
    kinds: { abandoned: graves.filter(g => g.kind !== 'failed').length, failed: graves.filter(g => g.kind === 'failed').length },
    withLesson: graves.filter(g => g.lesson).length, avgLife, shortest: shortest.sort((a, b) => a.days - b.days).slice(0, 3),
    revive: { total: revs.length, done, rate: revs.length ? Math.round(done / revs.length * 100) : 0 } };
}

// ---------- İçerik filtresi ----------
const BAD = ['amk', 'aq', 'sik', 'sikt', 'orospu', 'piç', 'pic', 'yarrak', 'göt', 'got', 'ananı', 'anani', 'siktir', 'amına', 'amina', 'pezevenk', 'kahpe', 'oç', 'fuck', 'shit'];
function badText(t) {
  const low = String(t || '').toLocaleLowerCase('tr');
  if (/(https?:\/\/|www\.|\.(com|net|org|xyz|ru)\b)/i.test(low)) return 'Bağlantı paylaşamazsın.';
  if (/(.)\1{7,}/.test(low)) return 'Aynı harfi bu kadar tekrar etme.';
  const words = low.split(/[^a-zçğıöşü0-9]+/);
  if (words.some(w => BAD.includes(w) || /^(amk|sik|orospu|yarra|siktir|amına|pezeven)/.test(w))) return 'Mezarlıkta kaba söz yok. Lütfen nazik ol.';
  return null;
}

function fromRow(r) {
  const d = v => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
  return { id: r.id, title: r.title, cat: r.cat, cause: r.cause, epitaph: r.epitaph, born: d(r.born), died: d(r.died),
    by: r.buried_by, revived: r.revived || 0, revived_done: r.revived_done || 0, kind: r.kind || 'abandoned', lesson: r.lesson || '', candles: r.candles, flowers: r.flowers, metoo: r.metoo,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at };
}

const SEED = [
  { title: 'Her sabah 6\'da koşu', cat: 'Spor', cause: 'Yarın başlarım', epitaph: 'Alarm çaldı. Kimse kalkmadı.', born: '2026-01-01', died: '2026-01-03', by: 'Mezarlık bekçisi', kind: 'abandoned', lesson: 'Sabah 6 yerine akşam 15 dakikayla başlamalıydım.', candles: 14, flowers: 6, metoo: 21 },
  { title: 'Duolingo İspanyolca serisi', cat: 'Dil öğrenme', cause: 'Dizi maratonu', epitaph: 'Baykuş hâlâ arıyor. Açmayın.', born: '2025-09-12', died: '2026-02-28', by: 'Mezarlık bekçisi', candles: 9, flowers: 11, metoo: 17 },
  { title: 'Kendi oyun motorumu yazacaktım', cat: 'Yan proje', cause: 'Mükemmeliyetçilik', epitaph: 'Mimarisi kusursuzdu. Kendisi hiç yoktu.', kind: 'failed', lesson: 'Önce çalışan küçük bir sürüm, sonra mükemmellik.', born: '2024-06-01', died: '2024-06-20', by: 'Mezarlık bekçisi', candles: 7, flowers: 3, metoo: 12 },
  { title: 'Şekeri bırakma kararı', cat: 'Diyet', cause: 'Sınav haftası', epitaph: 'Bir paket bisküviye yenik düştü.', born: '2026-11-01', died: '2026-11-04', by: 'Mezarlık bekçisi', candles: 5, flowers: 8, metoo: 9 },
  { title: 'Hackathon için mobil uygulama', cat: 'Yan proje', cause: 'Sonuç alamadım', epitaph: '48 saat uyanık kaldı. Demo günü açılmadı.', born: '2026-10-10', died: '2026-10-12', by: 'Mezarlık bekçisi', kind: 'failed', lesson: 'Son 6 saati teste ayır.', candles: 8, flowers: 9, metoo: 6 },
  { title: 'Yılda 52 kitap hedefi', cat: 'Kitap', cause: 'Hedef çok büyüktü', epitaph: 'Üçüncü kitabın 40. sayfasında huzura erdi.', born: '2026-01-01', died: '2026-03-15', by: 'Mezarlık bekçisi', candles: 4, flowers: 5, metoo: 15 },
  { title: 'Final haftası çalışma planı', cat: 'Ders', cause: 'Plansız başladım', epitaph: 'Renkli kalemlerle hazırlandı. Hiç açılmadı.', born: '2026-12-01', died: '2026-12-02', by: 'Mezarlık bekçisi', kind: 'abandoned', lesson: 'Plan yerine ilk 25 dakikayı hemen başlat.', candles: 11, flowers: 7, metoo: 19 },
  { title: 'Gitar öğrenme', cat: 'Hobi', cause: 'Motivasyon kaybı', epitaph: 'Üç akor öğrendi, parmakları pes etti.', born: '2025-05-10', died: '2025-06-02', by: 'Mezarlık bekçisi', kind: 'abandoned', lesson: 'Sevdiğim tek bir şarkıyla başlamalıydım.', candles: 6, flowers: 10, metoo: 8 },
  { title: 'Staj başvurusu', cat: 'Yan proje', cause: 'Sonuç alamadım', epitaph: '27 başvuru, 1 otomatik ret maili.', born: '2026-03-01', died: '2026-05-30', by: 'Mezarlık bekçisi', kind: 'failed', lesson: 'Her başvuruya özel kısa bir not eklemek işe yarıyor.', candles: 13, flowers: 12, metoo: 10 },
  { title: 'Spor salonu üyeliği', cat: 'Spor', cause: 'Yarın başlarım', epitaph: 'Bir yıllık ödendi. İki kez gidildi.', born: '2026-01-02', died: '2026-01-20', by: 'Mezarlık bekçisi', kind: 'abandoned', lesson: 'Evden çıkmadan yapılacak 10 dakikalık bir rutin daha gerçekçi.', candles: 9, flowers: 4, metoo: 23 },
  { title: 'İngilizce sınavından 80 almak', cat: 'Dil öğrenme', cause: 'Hedef çok büyüktü', epitaph: '65 aldı. Yine de gurur duyuyoruz.', born: '2026-09-01', died: '2026-11-15', by: 'Mezarlık bekçisi', kind: 'failed', lesson: 'Deneme sınavlarını sona bırakma.', candles: 7, flowers: 14, metoo: 5 },
  { title: 'Erken yatma kararı', cat: 'Diğer', cause: 'Dizi maratonu', epitaph: 'Sadece bir bölüm daha dedi. Sabah oldu.', born: '2026-10-05', died: '2026-10-05', by: 'Mezarlık bekçisi', kind: 'abandoned', lesson: 'Telefonu yatak odası dışında şarj et.', candles: 3, flowers: 6, metoo: 27 },
];

// ---------- Yardımcılar ----------
const hits = new Map(); // basit istek sınırı: IP başına dakikada 30 yazma
function limited(ip) {
  const now = Date.now(); const h = (hits.get(ip) || []).filter(t => now - t < 60000);
  h.push(now); hits.set(ip, h); return h.length > 30;
}
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((ok, fail) => {
    let s = ''; req.on('data', c => { s += c; if (s.length > 10000) { fail(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { const v = JSON.parse(s || '{}'); ok(v && typeof v === 'object' ? v : {}); } catch (e) { ok({}); } });
  });
}
const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const isDate = v => !v || /^\d{4}-\d{2}-\d{2}$/.test(v);

// ---------- Sunucu ----------
const INDEX = path.join(__dirname, 'public', 'index.html');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html'))
      return send(res, 200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');
    const vid = /^[a-zA-Z0-9-]{8,64}$/.test(req.headers['x-visitor'] || '') ? req.headers['x-visitor'] : null;
    if (req.method === 'GET' && (url.pathname === '/disiplin' || url.pathname === '/disiplin.html')) { res.writeHead(302, { Location: '/#disiplin' }); return res.end(); }
    if (req.method === 'GET' && (url.pathname === '/mezarlik' || url.pathname === '/bahce.html')) { res.writeHead(302, { Location: '/#buyuk' }); return res.end(); }
    if (req.method === 'GET' && url.pathname === '/api/me') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, await store.me(vid));
    }
    if (req.method === 'GET' && url.pathname === '/api/meta') return send(res, 200, { cats: CATS, causes: CAUSES });
    if (req.method === 'GET' && url.pathname === '/api/graves') {
      const cat = CATS.includes(url.searchParams.get('cat')) ? url.searchParams.get('cat') : null;
      return send(res, 200, await store.list(url.searchParams.get('sort'), cat));
    }
    if (req.method === 'GET' && url.pathname === '/api/stats') return send(res, 200, await store.stats());
    if (req.method === 'POST' && url.pathname === '/api/graves') {
      if (limited(ip)) return send(res, 429, { error: 'Biraz yavaş. Mezarlık kazıcısı yoruldu.' });
      const b = await readBody(req);
      const g = { title: clean(b.title, 60), cat: b.cat, cause: b.cause, epitaph: clean(b.epitaph, 120), born: b.born || null, died: b.died || null, by: clean(b.by, 30) || 'Anonim yaslı', kind: KINDS.includes(b.kind) ? b.kind : 'abandoned', lesson: clean(b.lesson, 120), owner: vid };
      if (g.title.length < 2) return send(res, 400, { error: 'Neyi gömdüğünü yaz.' });
      if (g.epitaph.length < 2) return send(res, 400, { error: 'Mezar taşı yazısı boş kalamaz.' });
      if (!CATS.includes(g.cat) || !CAUSES.includes(g.cause)) return send(res, 400, { error: 'Kategori ya da ölüm sebebi geçersiz.' });
      if (!isDate(g.born) || !isDate(g.died)) return send(res, 400, { error: 'Tarih biçimi geçersiz.' });
      const bad = badText(g.title) || badText(g.epitaph) || badText(g.lesson) || badText(g.by);
      if (bad) return send(res, 400, { error: bad });
      if (g.born && g.died && g.born > g.died) return send(res, 400, { error: 'Ölüm tarihi doğumdan önce olamaz. Bu kadar da erteleme olmaz.' });
      const grave = await store.add(g);
      const me = vid ? await store.earn(vid, 2) : null;
      return send(res, 201, { ...grave, me });
    }
    if (req.method === 'GET' && url.pathname === '/api/mine') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, { graves: await store.mine(vid), revivals: await store.myRevivals(vid) });
    }
    if (req.method === 'GET' && url.pathname === '/api/analytics') return send(res, 200, analytics(await store.allForAnalytics()));
    if (req.method === 'GET' && url.pathname === '/api/revivals') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, await store.myRevivals(vid));
    }
    const rv = url.pathname.match(/^\/api\/graves\/([\w-]{1,64})\/revive$/);
    if (req.method === 'POST' && rv) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      if (limited(ip)) return send(res, 429, { error: 'Biraz yavaş, bir dakika dinlen.' });
      const b = await readBody(req); const step = clean(b.step, 140);
      if (step.length < 3) return send(res, 400, { error: 'İlk adımı yaz.' });
      const bad = badText(step); if (bad) return send(res, 400, { error: bad });
      const x = await store.revive(rv[1], vid, step);
      return x ? send(res, 201, x) : send(res, 404, { error: 'Mezar bulunamadı.' });
    }
    const rday = url.pathname.match(/^\/api\/revivals\/([\w-]{1,64})\/day$/);
    if (req.method === 'POST' && rday) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      const b = await readBody(req);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.day || '')) return send(res, 400, { error: 'Gün geçersiz.' });
      const diff = (new Date(b.day + 'T12:00:00Z') - Date.now()) / 864e5;
      if (diff > 1.5 || diff < -60) return send(res, 400, { error: 'Sadece son 60 günü işaretleyebilirsin.' });
      const x = await store.toggleDay(rday[1], vid, b.day);
      return x ? send(res, 200, x) : send(res, 404, { error: 'Plan bulunamadı.' });
    }
    const rd = url.pathname.match(/^\/api\/revivals\/([\w-]{1,64})\/done$/);
    if (req.method === 'POST' && rd) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      const x = await store.doneRevival(rd[1], vid);
      return x ? send(res, 200, x) : send(res, 404, { error: 'Plan bulunamadı.' });
    }
    const m = url.pathname.match(/^\/api\/graves\/([\w-]{1,64})\/(candle|flower|metoo)$/);
    if (req.method === 'POST' && m) {
      if (limited(ip)) return send(res, 429, { error: 'Bu kadar yas fazla. Bir dakika dinlen.' });
      let me = null;
      if (m[2] === 'candle') {
        if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
        me = await store.spend(vid);
        if (!me) return send(res, 402, { error: 'Mum hakkın kalmadı. Bir iş gömerek 2 mum kazan.', candles: 0 });
      }
      const g = await store.react(m[1], REACTIONS[m[2]]);
      if (!g && me) await store.earn(vid, 1); // mezar yoksa mumu iade et
      return g ? send(res, 200, { ...g, me }) : send(res, 404, { error: 'Mezar bulunamadı.' });
    }
    send(res, 404, { error: 'Burada kimse yatmıyor.' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Mezarlıkta bir aksilik oldu.' });
  }
});

store.init().then(() => server.listen(PORT, () => console.log('Erteleme Mezarlığı açık: http://localhost:' + PORT)))
  .catch(e => { console.error('Veritabanı başlatılamadı', e); process.exit(1); });
