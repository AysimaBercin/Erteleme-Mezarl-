// Erteleme Mezarlığı — Node.js (bağımlılık: pg) + PostgreSQL
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const CATS = ['Spor', 'Dil öğrenme', 'Yan proje', 'Diyet', 'Kitap', 'Ders', 'Hobi', 'Diğer'];
const CAUSES = ['Yarın başlarım', 'Hedef çok büyüktü', 'Plansız başladım', 'Sonuç alamadım', 'Motivasyon kaybı', 'Telefon ve diziler', 'Sınav haftası', 'Mükemmeliyetçilik', 'Başka işe geçtim', 'Diğer'];
const KINDS = ['abandoned', 'failed'];
const REVIVE_REWARD = 3;
const DEFAULT_EPITAPH = 'Bir gün başlanacaktı.';
const REACTIONS = { candle: 'candles', flower: 'flowers', metoo: 'metoo' };
const CITIES = { 'İstanbul': [41.01, 28.98], 'Ankara': [39.93, 32.86], 'İzmir': [38.42, 27.14], 'Bursa': [40.19, 29.06], 'Antalya': [36.90, 30.70], 'Eskişehir': [39.78, 30.52], 'Konya': [37.87, 32.48], 'Adana': [37.00, 35.32], 'Gaziantep': [37.07, 37.38], 'Kayseri': [38.73, 35.48], 'Samsun': [41.29, 36.33], 'Trabzon': [41.00, 39.72], 'Diyarbakır': [37.91, 40.24], 'Erzurum': [39.90, 41.27], 'Denizli': [37.78, 29.09] };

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
      // Eski sebep adlarını daha anlaşılır adlarla değiştir (kayıt silinmez, yalnız etiket güncellenir).
      await pool.query(`UPDATE graves SET cause = 'Telefon ve diziler' WHERE cause = 'Dizi maratonu'`);
      await pool.query(`UPDATE graves SET cause = 'Başka işe geçtim' WHERE cause = 'Yeni bir fikir'`);
      await pool.query(`ALTER TABLE graves ADD COLUMN IF NOT EXISTS owner TEXT`);
      await pool.query(`CREATE TABLE IF NOT EXISTS revivals (id TEXT PRIMARY KEY, grave_id TEXT NOT NULL, visitor TEXT NOT NULL,
        step TEXT NOT NULL, done BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_at TIMESTAMPTZ)`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS days TEXT NOT NULL DEFAULT '[]'`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS bdays TEXT NOT NULL DEFAULT '[]'`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS plan_b TEXT NOT NULL DEFAULT ''`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT ''`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS goal INT NOT NULL DEFAULT 7`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS woke_at TIMESTAMPTZ`);
      await pool.query(`ALTER TABLE revivals ADD COLUMN IF NOT EXISTS broken_at TIMESTAMPTZ`);
      await pool.query(`CREATE TABLE IF NOT EXISTS visitors (id TEXT PRIMARY KEY, candles INT NOT NULL DEFAULT 1,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await pool.query('CREATE INDEX IF NOT EXISTS revivals_by_grave ON revivals(grave_id)');
      await pool.query('CREATE INDEX IF NOT EXISTS revivals_by_visitor ON revivals(visitor, status, created_at DESC)');
      await pool.query('CREATE INDEX IF NOT EXISTS graves_by_owner ON graves(owner, created_at DESC)');
    },
    async list(sort, cat) {
      const order = sort === 'mourned' ? '(candles + flowers + metoo) DESC, created_at DESC' : 'created_at DESC';
      const args = [];
      let where = '';
      if (cat === 'Diğer') { where = 'WHERE NOT (cat = ANY($1))'; args.push(CATS.filter(c => c !== 'Diğer')); }
      else if (cat) { where = 'WHERE cat = $1'; args.push(cat); }
      const { rows } = await pool.query(`SELECT g.*, (SELECT count(*) FROM revivals r WHERE r.grave_id = g.id)::int AS revived,
        (SELECT count(*) FROM revivals r WHERE r.grave_id = g.id AND r.done)::int AS revived_done
        FROM graves g ${where.replace('cat', 'g.cat')} ORDER BY ${order} LIMIT 500`, args);
      const rv = await pool.query('SELECT grave_id, days, goal, created_at, broken_at FROM revivals');
      const br = {}; rv.rows.forEach(r => { if (r.broken_at || isBroken(parseDays(r.days), r.goal, r.created_at)) br[r.grave_id] = (br[r.grave_id] || 0) + 1; });
      return rows.map(r => ({ ...fromRow(r), revived_broken: br[r.id] || 0 }));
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
    async revive(graveId, vid, step, planB, city, goal) {
      const g = await pool.query('SELECT id FROM graves WHERE id = $1', [graveId]);
      if (!g.rows[0]) return null;
      const dup = await pool.query(`SELECT 1 FROM revivals WHERE grave_id = $1 AND visitor = $2 AND status = 'active' LIMIT 1`, [graveId, vid]);
      if (dup.rows[0]) return 'dup';
      const { rows } = await pool.query(`INSERT INTO revivals (id, grave_id, visitor, step, plan_b, city, goal) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [crypto.randomUUID(), graveId, vid, step, planB, city, goal]);
      return revRow(rows[0]);
    },
    async getRevival(id) {
      const { rows } = await pool.query(`SELECT r.*, g.title, g.cat FROM revivals r JOIN graves g ON g.id = r.grave_id WHERE r.id = $1 AND r.status = 'active'`, [id]);
      return rows[0] ? revRow(rows[0]) : null;
    },
    async myRevivals(vid) {
      const { rows } = await pool.query(`SELECT r.*, g.title, g.cat FROM revivals r JOIN graves g ON g.id = r.grave_id WHERE r.visitor = $1 AND r.status = 'active' ORDER BY r.created_at DESC LIMIT 50`, [vid]);
      return rows.map(revRow);
    },
    async doneRevival(id, vid) {
      const { rows } = await pool.query(`UPDATE revivals SET done = true, done_at = now() WHERE id = $1 AND visitor = $2 RETURNING *`, [id, vid]);
      return rows[0] ? revRow(rows[0]) : null;
    },
    async toggleDay(id, vid, day, b, mark) {
      const cur = await pool.query(`SELECT * FROM revivals WHERE id = $1 AND visitor = $2 AND status = 'active'`, [id, vid]);
      const c = cur.rows[0]; if (!c) return null;
      if (day < trDate(c.created_at)) return 'early';
      if (mark && parseDays(c.days).includes(day)) return revRow(c);
      const t = flip(parseDays(c.days), parseDays(c.bdays), day, b), broke = !c.broken_at && isBroken(t.days, c.goal, c.created_at);
      const { rows } = await pool.query(`UPDATE revivals SET days = $3, bdays = $4, done = $5, done_at = CASE WHEN $5 THEN coalesce(done_at, now()) ELSE NULL END,
        broken_at = CASE WHEN $6 THEN now() ELSE broken_at END WHERE id = $1 AND visitor = $2 RETURNING *`, [id, vid, JSON.stringify(t.days), JSON.stringify(t.bdays), t.days.length > 0, broke]);
      return revRow(rows[0]);
    },
    async setRevival(id, vid, op, goal) {
      const sql = { goal: 'goal = $3', wake: 'woke_at = now()', abandon: `status = 'abandoned'` }[op];
      const { rows } = await pool.query(`UPDATE revivals SET ${sql} WHERE id = $1 AND visitor = $2 AND status = 'active' RETURNING *`, op === 'goal' ? [id, vid, goal] : [id, vid]);
      return rows[0] ? revRow(rows[0]) : null;
    },
    async allForAnalytics() {
      const g = await pool.query('SELECT * FROM graves');
      const r = await pool.query('SELECT grave_id, done FROM revivals');
      return { graves: g.rows.map(fromRow), revs: r.rows.map(x => ({ graveId: x.grave_id, done: x.done })) };
    },
    async stats() {
      const { rows } = await pool.query(`SELECT count(*)::int AS graves, (SELECT count(DISTINCT grave_id)::int FROM revivals) AS revived, coalesce(sum(candles),0)::int AS candles,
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
      let r = mem.filter(g => !cat || g.cat === cat || (cat === 'Diğer' && !CATS.includes(g.cat)));
      r.sort(sort === 'mourned' ? (a, b) => (b.candles + b.flowers + b.metoo) - (a.candles + a.flowers + a.metoo) || b.createdAt.localeCompare(a.createdAt)
                                : (a, b) => b.createdAt.localeCompare(a.createdAt));
      return r.slice(0, 500).map(({ owner, ...g }) => ({ ...g, revived: revs.filter(x => x.graveId === g.id).length, revived_done: revs.filter(x => x.graveId === g.id && x.done).length, revived_broken: revs.filter(x => x.graveId === g.id && (x.brokenAt || isBroken(x.days || [], x.goal, x.createdAt))).length }));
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
    async revive(graveId, vid, step, planB, city, goal) { if (!mem.find(x => x.id === graveId)) return null; if (revs.some(y => y.graveId === graveId && y.visitor === vid && y.status === 'active')) return 'dup'; const x = { id: crypto.randomUUID(), graveId, visitor: vid, step, planB, city, goal, status: 'active', done: false, createdAt: new Date().toISOString() }; revs.push(x); return revOut(x); },
    async getRevival(id) { const x = revs.find(y => y.id === id && y.status === 'active'); if (!x) return null; const g = mem.find(y => y.id === x.graveId) || {}; return { ...revOut(x), title: g.title, cat: g.cat }; },
    async myRevivals(vid) { return revs.filter(x => x.visitor === vid && x.status === 'active').reverse().map(x => { const g = mem.find(y => y.id === x.graveId) || {}; return { ...revOut(x), title: g.title, cat: g.cat }; }); },
    async doneRevival(id, vid) { const x = revs.find(y => y.id === id && y.visitor === vid); if (!x) return null; x.done = true; return revOut(x); },
    async toggleDay(id, vid, day, b, mark) { const x = revs.find(y => y.id === id && y.visitor === vid && y.status === 'active'); if (!x) return null; if (day < trDate(x.createdAt)) return 'early'; if (mark && (x.days || []).includes(day)) return revOut(x); Object.assign(x, flip(x.days || [], x.bdays || [], day, b)); x.done = x.days.length > 0; if (!x.brokenAt && isBroken(x.days, x.goal, x.createdAt)) x.brokenAt = new Date().toISOString(); return revOut(x); },
    async setRevival(id, vid, op, goal) { const x = revs.find(y => y.id === id && y.visitor === vid && y.status === 'active'); if (!x) return null; if (op === 'goal') x.goal = goal; if (op === 'wake') x.wokeAt = new Date().toISOString(); if (op === 'abandon') x.status = 'abandoned'; return revOut(x); },
    async allForAnalytics() { return { graves: mem, revs: revs.map(x => ({ graveId: x.graveId, done: x.done })) }; },
    async react(id, col) { const g = mem.find(x => x.id === id); if (!g) return null; g[col]++; const { owner, ...out } = g; return out; },
    async stats() {
      const sum = k => mem.reduce((s, g) => s + g[k], 0);
      const top = k => { const m = Object.create(null); mem.forEach(g => m[g[k]] = (m[g[k]] || 0) + 1); const e = Object.entries(m).sort((a, b) => b[1] - a[1])[0]; return e ? { [k]: e[0], n: e[1] } : null; };
      return { revived: new Set(revs.map(r=>r.graveId)).size, graves: mem.length, failed: mem.filter(g => g.kind === 'failed').length, lessons: mem.filter(g => g.lesson).length, candles: sum('candles'), flowers: sum('flowers'), metoo: sum('metoo'), topCause: top('cause'), topCat: top('cat') };
    },
  };
}

const revOut = x => ({ id: x.id, graveId: x.graveId, step: x.step, planB: x.planB || '', city: x.city || '', goal: x.goal || 7, status: x.status || 'active', wokeAt: x.wokeAt || null, brokenAt: x.brokenAt || null, done: x.done, days: x.days || [], bdays: x.bdays || [], createdAt: x.createdAt });
const parseDays = v => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const revRow = r => ({ id: r.id, graveId: r.grave_id, step: r.step, planB: r.plan_b || '', city: r.city || '', goal: r.goal || 7, status: r.status || 'active', wokeAt: iso(r.woke_at), brokenAt: iso(r.broken_at), done: r.done, days: parseDays(r.days), bdays: parseDays(r.bdays), title: r.title, cat: r.cat, createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at });
const iso = v => (v instanceof Date ? v.toISOString() : v || null);
const trDate = d => new Date(d || Date.now()).toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' });
function isBroken(days, goal, createdAt) {
  goal = goal || 7; const start = trDate(createdAt), set = new Set(days.filter(d => d >= start)), today = new Date(trDate() + 'T12:00:00Z');
  const m = new Date(start + 'T12:00:00Z'); m.setUTCDate(m.getUTCDate() - (m.getUTCDay() + 6) % 7);
  let counted = 0;
  for (; m <= today; m.setUTCDate(m.getUTCDate() + 7)) {
    let avail = 0, n = 0;
    for (let i = 0; i < 7; i++) { const d = new Date(m); d.setUTCDate(d.getUTCDate() + i); const k = d.toISOString().slice(0, 10); if (k >= start) avail++; if (set.has(k)) n++; }
    counted += Math.min(n, Math.max(1, Math.min(goal, avail)));
  }
  return counted >= goal * 3;
}
function flip(days, bdays, day, b) {
  if (days.includes(day) && (!b || bdays.includes(day))) return { days: days.filter(d => d !== day), bdays: bdays.filter(d => d !== day) };
  return { days: [...new Set([...days, day])].sort(), bdays: b ? [...new Set([...bdays, day])].sort() : bdays.filter(d => d !== day) };
}

const cache = new Map();
async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ms) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
}
async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const trDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' });
function sky(code) {
  if (code === 0) return 'açık';
  if (code <= 3) return 'parçalı bulutlu';
  if (code <= 48) return 'sisli';
  if (code <= 57) return 'çiseliyor';
  if (code <= 67) return 'yağmurlu';
  if (code <= 77) return 'karlı';
  if (code <= 82) return 'sağanak yağışlı';
  if (code <= 86) return 'kar sağanaklı';
  return 'fırtınalı';
}
async function weather(city) {
  const [lat, lon] = CITIES[city];
  return cached('w:' + city, 30 * 60000, async () => {
    const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m&timezone=Europe%2FIstanbul`);
    const c = j.current, temp = Math.round(c.temperature_2m), code = c.weather_code, wind = Math.round(c.wind_speed_10m);
    const reason = code >= 51 ? sky(code) : wind >= 40 ? 'rüzgârlı' : temp <= 2 ? 'çok soğuk' : temp >= 34 ? 'çok sıcak' : '';
    return { temp, code, wind, text: sky(code), bad: !!reason, reason };
  });
}
async function nextHoliday() {
  const y = Number(trDay().slice(0, 4));
  const list = await cached('h:' + y, 12 * 3600000, async () => (await Promise.all([y, y + 1].map(v => getJson(`https://date.nager.at/api/v3/PublicHolidays/${v}/TR`)))).flat());
  const today = trDay(), h = list.find(x => x.date >= today);
  if (!h) return null;
  return { name: h.localName.replace(/\s*\(.*?\)\s*/g, '').trim(), date: h.date, days: Math.round((new Date(h.date) - new Date(today)) / 864e5), tentative: /tentative/i.test(h.localName) };
}

// ---------- Analiz ----------
function analytics({ graves, revs }, period=0) {
  const now=Date.parse(trDate()+'T12:00:00Z');
  const dateAgo=n=>new Date(now-n*86400000).toISOString().slice(0,10);
  const week=Array.from({length:7},(_,i)=>({date:dateAgo(6-i),n:0}));
  const days=new Map(week.map(x=>[x.date,x]));
  const cutoff=period?dateAgo(period-1):'';
  graves=graves.filter(g=>{
    const d=trDate(g.createdAt);
    if(days.has(d)) days.get(d).n++;
    return d>=cutoff;
  });
  const ids=new Set(graves.map(g=>g.id));
  revs=revs.filter(r=>ids.has(r.graveId));
  const count = k => { const m = Object.create(null); graves.forEach(g => m[g[k]] = (m[g[k]] || 0) + 1); return Object.entries(m).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n); };
  const life = Object.create(null); const shortest = [];
  graves.forEach(g => {
    if (!g.born || !g.died) return;
    const d = Math.max(0, Math.round((new Date(g.died) - new Date(g.born)) / 864e5));
    (life[g.cat] = life[g.cat] || []).push(d); shortest.push({ title: g.title, days: d });
  });
  const avgLife = Object.entries(life).map(([name, a]) => ({ name, days: Math.round(a.reduce((s, x) => s + x, 0) / a.length), n: a.length })).sort((a, b) => a.days - b.days);
  const done = revs.filter(x => x.done).length;
  return { week, total: graves.length, causes: count('cause'), cats: count('cat'),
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
  const d = v => (v instanceof Date ? v.toLocaleDateString('en-CA') : v);
  return { id: r.id, title: r.title, cat: r.cat, cause: r.cause, epitaph: r.epitaph, born: d(r.born), died: d(r.died),
    by: r.buried_by, revived: r.revived || 0, revived_done: r.revived_done || 0, kind: r.kind || 'abandoned', lesson: r.lesson || '', candles: r.candles, flowers: r.flowers, metoo: r.metoo,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at };
}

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
    let s = '', bytes = 0;
    req.setEncoding('utf8');
    req.on('data', c => {
      bytes += Buffer.byteLength(c);
      if (bytes <= 10000) s += c;
    });
    req.on('error', fail);
    req.on('end', () => {
      if (bytes > 10000) return fail(Object.assign(new Error('İstek çok büyük.'), { status:413 }));
      try {
        const v = JSON.parse(s || '{}');
        if (v && typeof v === 'object' && !Array.isArray(v)) return ok(v);
      } catch {}
      fail(Object.assign(new Error('Geçersiz JSON verisi.'), { status:400 }));
    });
  });
}
const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const isDate = v => v==null || (typeof v==='string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v && v>='0001-01-01');

// ---------- Takvim hatırlatması (üyeliksiz: Google Takvim bağlantısı ve .ics dosyası) ----------
// Üç haftalık hatırlatmaların gün sayısı haftalık hedefle aynı olmalı.
const REMIND_DAYS = { 7: [0, 1, 2, 3, 4, 5, 6], 5: [1, 2, 3, 4, 5], 3: [1, 3, 5], 1: [3] };
const RRULE_DAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const TR_OFFSET = 3 * 3600000; // Türkiye 2016'dan beri yıl boyu UTC+3
const pad2 = n => String(n).padStart(2, '0');
const stamp = d => d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + 'T' + pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + '00';
function reminderPlan(p, time, now = Date.now()) {
  const [hh, mm] = time.split(':').map(Number), days = REMIND_DAYS[p.goal] || REMIND_DAYS[7];
  // "Yerel" tarih: UTC alanları İstanbul saatini gösteren bir Date
  const local = new Date(now + TR_OFFSET);
  let first = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hh, mm));
  while (first.getTime() <= local.getTime() || !days.includes(first.getUTCDay())) first = new Date(first.getTime() + 864e5);
  const lastDay = new Date(first.getTime() + 20 * 864e5); // ilk hatırlatmadan itibaren 3 hafta
  const until = new Date(Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), lastDay.getUTCDate(), 23, 59) - TR_OFFSET);
  const end = new Date(first.getTime() + 15 * 60000);
  const rrule = p.goal === 7 ? `FREQ=DAILY;UNTIL=${stamp(until)}Z` : `FREQ=WEEKLY;BYDAY=${days.map(d => RRULE_DAY[d]).join(',')};UNTIL=${stamp(until)}Z`;
  return { start: stamp(first), end: stamp(end), rrule };
}
function reminderText(p, site) {
  return { title: 'Dirilt: ' + (p.title || 'ilk adım'), details: `Bugünkü küçük adımın: ${p.step}\nYaptıysan günü işaretle: ${site}#planlar\nErteleme Mezarlığı` };
}
function googleLink(p, time, site) {
  const r = reminderPlan(p, time), t = reminderText(p, site);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: t.title, dates: r.start + '/' + r.end, ctz: 'Europe/Istanbul', details: t.details, recur: 'RRULE:' + r.rrule });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}
const icsEsc = v => String(v).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function icsFold(line) { // RFC 5545: satırlar 75 baytı geçmez, devamı boşlukla başlar
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) { const b = Buffer.byteLength(ch); if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; } cur += ch; bytes += b; }
  out.push(cur); return out.join('\r\n ');
}
function reminderIcs(p, time, site) {
  const r = reminderPlan(p, time), t = reminderText(p, site);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Erteleme Mezarligi//Dirilt//TR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Istanbul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0300', 'TZNAME:+03', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT', `UID:${p.id}-${time.replace(':', '')}@erteleme-mezarligi`, `DTSTAMP:${stamp(new Date())}Z`,
    `DTSTART;TZID=Europe/Istanbul:${r.start}`, `DTEND;TZID=Europe/Istanbul:${r.end}`, `RRULE:${r.rrule}`,
    `SUMMARY:${icsEsc(t.title)}`, `DESCRIPTION:${icsEsc(t.details)}`, `URL:${site}#planlar`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(t.title)}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

// ---------- Sunucu ----------
const INDEX = path.join(__dirname, 'public', 'index.html');
const assets = path.join(__dirname,'public','assets');
const types={'.webp':'image/webp','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8'};
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); }
  catch { return send(res,400,{error:'Geçersiz adres.'}); }
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (req.method === 'GET' && /^\/assets\/[a-zA-Z0-9-]+\.(webp|css|woff2|txt)$/.test(url.pathname)) {
      const file = path.join(assets,path.basename(url.pathname));
      if (!fs.existsSync(file)) return send(res,404,'Dosya bulunamadı.','text/plain');
      res.writeHead(200,{'Content-Type':types[path.extname(file)],'Cache-Control':'public, max-age=0, must-revalidate','X-Content-Type-Options':'nosniff'});
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html'))
      return send(res, 200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');
    if (req.method === 'GET' && (url.pathname === '/gizlilik' || url.pathname === '/gizlilik.html'))
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', 'gizlilik.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/og.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'og.png')));
    }
    const vid = /^[a-zA-Z0-9-]{8,64}$/.test(req.headers['x-visitor'] || '') ? req.headers['x-visitor'] : null;
    if (req.method === 'GET' && (url.pathname === '/disiplin' || url.pathname === '/disiplin.html')) { res.writeHead(302, { Location: '/#disiplin' }); return res.end(); }
    if (req.method === 'GET' && (url.pathname === '/mezarlik' || url.pathname === '/bahce.html')) { res.writeHead(302, { Location: '/#buyuk' }); return res.end(); }
    if (req.method === 'GET' && url.pathname === '/api/me') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, await store.me(vid));
    }
    if (req.method === 'GET' && url.pathname === '/api/meta') return send(res, 200, { cats: CATS, causes: CAUSES, cities: Object.keys(CITIES) });
    if (req.method === 'GET' && url.pathname === '/api/conditions') {
      const city = CITIES[url.searchParams.get('city')] ? url.searchParams.get('city') : null;
      const [w, h] = await Promise.allSettled([city ? weather(city) : Promise.resolve(null), nextHoliday()]);
      return send(res, 200, { city, weather: w.value || null, holiday: h.value || null });
    }
    if (req.method === 'GET' && url.pathname === '/api/graves') {
      const cat = CATS.includes(url.searchParams.get('cat')) ? url.searchParams.get('cat') : null;
      return send(res, 200, await store.list(url.searchParams.get('sort'), cat));
    }
    if (req.method === 'GET' && url.pathname === '/api/stats') return send(res, 200, await store.stats());
    if (req.method === 'POST' && url.pathname === '/api/graves') {
      if (limited(ip)) return send(res, 429, { error: 'Biraz yavaş. Mezarlık kazıcısı yoruldu.' });
      const b = await readBody(req);
      const catOther = clean(b.catOther, 24);
      const g = { title: clean(b.title, 60), cat: b.cat === 'Diğer' && catOther.length >= 2 ? catOther : b.cat, cause: b.cause, epitaph: clean(b.epitaph, 120), born: b.born || null, died: b.died || null, by: clean(b.by, 30), kind: KINDS.includes(b.kind) ? b.kind : 'abandoned', lesson: clean(b.lesson, 120), owner: vid };
      if (g.title.length < 2) return send(res, 400, { error: 'Neyi gömdüğünü yaz.' });
      if (g.epitaph.length < 2) g.epitaph = DEFAULT_EPITAPH;
      if (!CATS.includes(b.cat) || !CAUSES.includes(g.cause)) return send(res, 400, { error: 'Kategori ya da ölüm sebebi geçersiz.' });
      if (!isDate(g.born) || !isDate(g.died)) return send(res, 400, { error: 'Tarih biçimi geçersiz.' });
      const bad = badText(g.title) || badText(g.cat) || badText(g.epitaph) || badText(g.lesson) || badText(g.by);
      if (bad) return send(res, 400, { error: bad });
      if (g.born > trDate() || g.died > trDate()) return send(res,400,{error:'Gelecekteki bir tarihi seçemezsin.'});
      if (g.born && g.died && g.born > g.died) return send(res, 400, { error: 'Ölüm tarihi doğumdan önce olamaz. Bu kadar da erteleme olmaz.' });
      const grave = await store.add(g);
      const me = vid ? await store.me(vid) : null;
      return send(res, 201, { ...grave, me });
    }
    if (req.method === 'GET' && url.pathname === '/api/mine') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, { graves: await store.mine(vid), revivals: await store.myRevivals(vid) });
    }
    if (req.method === 'GET' && url.pathname === '/api/analytics') {
      const period=Number(url.searchParams.get('days')||0);
      if (![0,7,30].includes(period)) return send(res,400,{error:'Geçersiz dönem.'});
      return send(res, 200, analytics(await store.allForAnalytics(), period));
    }
    if (req.method === 'GET' && url.pathname === '/api/revivals') {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      return send(res, 200, await store.myRevivals(vid));
    }
    const rv = url.pathname.match(/^\/api\/graves\/([\w-]{1,64})\/revive$/);
    if (req.method === 'POST' && rv) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      if (limited(ip)) return send(res, 429, { error: 'Biraz yavaş, bir dakika dinlen.' });
      const b = await readBody(req); const step = clean(b.step, 140), planB = clean(b.planB, 140), city = CITIES[b.city] ? b.city : '', goal = [1, 3, 5, 7].includes(b.goal) ? b.goal : 0;
      if (step.length < 3) return send(res, 400, { error: 'İlk adımı yaz.' });
      if (!goal) return send(res, 400, { error: 'Haftalık hedefini seç.' });
      const bad = badText(step) || badText(planB); if (bad) return send(res, 400, { error: bad });
      const x = await store.revive(rv[1], vid, step, planB, city, goal);
      if (x === 'dup') return send(res, 409, { error: 'Bu işi zaten dirilttin. Diriltme planlarında devam edebilirsin.' });
      if (!x) return send(res, 404, { error: 'Mezar bulunamadı.' });
      const me = await store.earn(vid, REVIVE_REWARD); // her yeni diriltme 3 mum hakkı kazandırır
      return send(res, 201, { ...x, me });
    }
    const rday = url.pathname.match(/^\/api\/revivals\/([\w-]{1,64})\/day$/);
    if (req.method === 'POST' && rday) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      const b = await readBody(req);
      if (!b.day || !isDate(b.day)) return send(res, 400, { error: 'Gün geçersiz.' });
      const today = trDate(), back = Math.round((Date.parse(today) - Date.parse(b.day)) / 864e5);
      if (back < 0) return send(res, 400, { error: 'Gelecek günleri işaretleyemezsin.' });
      if (back > 6) return send(res, 400, { error: 'Sadece son 7 günü işaretleyebilirsin.' });
      const x = await store.toggleDay(rday[1], vid, b.day, b.b === true, b.mark === true);
      if (x === 'early') return send(res, 400, { error: 'Diriltmeden önceki günleri işaretleyemezsin.' });
      return x ? send(res, 200, x) : send(res, 404, { error: 'Plan bulunamadı.' });
    }
    const rop = url.pathname.match(/^\/api\/revivals\/([\w-]{1,64})\/(goal|wake|abandon)$/);
    if (req.method === 'POST' && rop) {
      if (!vid) return send(res, 400, { error: 'Ziyaretçi kimliği eksik.' });
      const b = await readBody(req), goal = [1, 3, 5, 7].includes(b.goal) ? b.goal : 0;
      if (rop[2] === 'goal' && !goal) return send(res, 400, { error: 'Haftalık hedefini seç.' });
      const x = await store.setRevival(rop[1], vid, rop[2], goal);
      return x ? send(res, 200, x) : send(res, 404, { error: 'Plan bulunamadı.' });
    }
    // Takvim hatırlatması: plan kimliği (tahmin edilemeyen UUID) yalnızca sahibinde olduğundan bağlantı başlık gerektirmez.
    const rcal = url.pathname.match(/^\/api\/revivals\/([\w-]{1,64})\/(google|takvim\.ics)$/);
    if (req.method === 'GET' && rcal) {
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(url.searchParams.get('saat') || '') ? url.searchParams.get('saat') : '20:00';
      const p = await store.getRevival(rcal[1]);
      if (!p) return send(res, 404, { error: 'Plan bulunamadı.' });
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'erteleme-mezarligi.onrender.com').split(',')[0].trim();
      const proto = String(req.headers['x-forwarded-proto'] || (/^(localhost|127\.)/.test(host) ? 'http' : 'https')).split(',')[0].trim();
      const site = (/^[\w.-]+(:\d+)?$/.test(host) ? proto + '://' + host : 'https://erteleme-mezarligi.onrender.com') + '/';
      if (rcal[2] === 'google') { res.writeHead(302, { Location: googleLink(p, time, site), 'Cache-Control': 'no-store' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="dirilt-hatirlatma.ics"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(reminderIcs(p, time, site));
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
        if (!me) return send(res, 402, { error: 'Mum hakkın kalmadı. Bir işi dirilttiğinde 3 mum kazanırsın.', candles: 0 });
      }
      const g = await store.react(m[1], REACTIONS[m[2]]);
      if (!g && me) await store.earn(vid, 1); // mezar yoksa mumu iade et
      return g ? send(res, 200, { ...g, me }) : send(res, 404, { error: 'Mezar bulunamadı.' });
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Burada kimse yatmıyor.' });
    send(res, 404, fs.readFileSync(path.join(__dirname, 'public', '404.html')), 'text/html; charset=utf-8');
  } catch (e) {
    if (e.status === 400 || e.status === 413) return send(res,e.status,{error:e.message});
    console.error(e);
    send(res, 500, { error: 'Mezarlıkta bir aksilik oldu.' });
  }
});

store.init().then(() => server.listen(PORT, process.env.HOST || '0.0.0.0', () => console.log('Erteleme Mezarlığı açık: http://localhost:' + PORT)))
  .catch(e => { console.error('Veritabanı başlatılamadı', e); process.exit(1); });
module.exports = server;
