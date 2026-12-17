// 垃圾車 Cloudflare Worker
// 1. 每分鐘檢查你設定提醒的清運點，垃圾車預估約 N 分鐘內到站時，用 LINE 推播通知
// 2. /?url=… 代理新北即時位置給網頁使用（加上跨網域標頭）
//
// 需要的設定（由 GitHub Actions 自動部署時帶入，見 README）：
//   KV 綁定 KV、祕密 LINE_ACCESS_TOKEN、LINE_USER_ID、WATCH_KEY

const NT_CAR = 'https://data.ntpc.gov.tw/api/datasets/28ab4122-60e1-4065-98e5-abccb69aaca6/json';
const ALLOW = ['https://data.ntpc.gov.tw/api/datasets/', 'https://data.taipei/api/'];
const PAGE_URL = 'https://shoryutw-cloud.github.io/garbage-truck/';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Watch-Key' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

// ---------- 時間（臺灣） ----------
function twNow(ms = Date.now()) {
  const d = new Date(ms + 8 * 3600e3);
  return { date: d.toISOString().slice(0, 10), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 };
}
const hhmm = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const dist = (a, b, c, d) => { const R = 6371000, r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.sqrt(x * x + y * y) * R; };

// ---------- 提醒清單（全部存在 KV 的一個鍵，省讀取次數） ----------
async function getWatches(env) { return (await env.KV.get('watches', 'json')) || {}; }
async function putWatches(env, w) { await env.KV.put('watches', JSON.stringify(w)); }

function checkWatch(body) {
  if (!body || typeof body !== 'object') return '格式錯誤';
  if (!body.id || !body.name || !Array.isArray(body.lines) || !body.lines.length) return '缺少欄位';
  if (body.lines.length > 8) return '路線太多';
  for (const l of body.lines) {
    if (!l.id || !Array.isArray(l.stops) || l.stops.length > 600 || typeof l.target !== 'number') return '路線格式錯誤';
  }
  return null;
}

// ---------- 推算 ----------
function truckMin(t) { const m = /(\d{1,2}):(\d{2}):?(\d{2})?$/.exec(t.time || ''); return m ? +m[1] * 60 + +m[2] + (+m[3] || 0) / 60 : null; }
// stops: [[站序, 緯度, 經度, 表定分鐘], ...]（依站序排好）
function progress(stops, truck, tMin) {
  let best = 0, bestScore = Infinity;
  stops.forEach((s, i) => {
    const score = dist(truck.lat, truck.lng, s[1], s[2]) + (s[3] != null ? Math.abs(s[3] - tMin) * 12 : 0);
    if (score < bestScore) { bestScore = score; best = i; }
  });
  return best;
}

async function fetchTrucks() {
  let all = [], size = 1000;
  for (let page = 0; page < 10; page++) {
    const r = await fetch(`${NT_CAR}?page=${page}&size=${size}`, { headers: { 'User-Agent': 'garbage-truck-worker' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('新北 API HTTP ' + r.status);
    const a = await r.json();
    all = all.concat(a);
    if (page === 0 && a.length < size && [100, 200, 250, 500].includes(a.length)) { size = a.length; continue; }
    if (a.length < size) break;
  }
  return all.map(r => ({ line: String(r.lineid), car: r.car, time: r.time, lat: +r.latitude, lng: +r.longitude })).filter(t => t.lat && t.lng);
}

async function pushLine(env, text) {
  const r = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_ACCESS_TOKEN },
    body: JSON.stringify({ to: env.LINE_USER_ID, messages: [{ type: 'text', text }] })
  });
  if (!r.ok) throw new Error('LINE 推播失敗 HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
}

// 每分鐘執行一次
export async function tick(env, nowMs = Date.now()) {
  const now = twNow(nowMs);
  const watches = await getWatches(env);
  let changed = false;
  const log = [];

  // 換日：重設當天狀態；一次性的提醒過期就刪除
  for (const [id, w] of Object.entries(watches)) {
    if (w.day !== now.date) {
      if (!w.repeat && w.day) { delete watches[id]; changed = true; continue; }
      w.day = now.date; w.sent = {}; w.done = {}; changed = true;
    }
  }

  // 今天需要盯的路線：今天有收運、還沒通知、還沒經過，且在表定時間前後的時段內
  const active = [];
  for (const w of Object.values(watches)) for (const l of w.lines) {
    if (l.days && l.days[now.dow] !== '1') continue;
    if (w.sent[l.id] || w.done[l.id]) continue;
    const ti = l.stops.findIndex(s => s[0] === l.target);
    if (ti < 0) continue;
    const tMin = l.stops[ti][3];
    const first = l.stops[0][3];
    if (tMin == null || now.min < (first ?? tMin) - 60 || now.min > tMin + 90) continue;
    active.push({ w, l, ti, tMin });
  }
  if (!active.length) { if (changed) await putWatches(env, watches); return { active: 0, log }; }

  let trucks = null;
  if (active.some(a => a.l.city !== '臺北市')) {
    try { trucks = await fetchTrucks(); } catch (e) { log.push('即時位置取得失敗：' + e.message); }
  }

  for (const { w, l, ti, tMin } of active) {
    let eta = null, car = '', far = null, live = false;
    if (l.city === '臺北市') {
      eta = tMin - now.min;   // 臺北沒有即時位置，依表定
    } else if (trucks) {
      let best = null;
      for (const t of trucks.filter(t => t.line === l.id)) {
        const tm = truckMin(t) ?? now.min;
        const idx = progress(l.stops, t, tm);
        if (idx > ti) continue;   // 這台已經過了
        const cur = l.stops[idx];
        let m = idx === ti ? 0 : (cur[3] != null ? tMin - cur[3] : null);
        if (m == null) continue;
        m = Math.max(0, m - (now.min - tm));
        if (!best || m < best.m) best = { m, t };
      }
      const onLine = trucks.filter(t => t.line === l.id);
      if (best) { eta = best.m; car = best.t.car; far = Math.round(dist(best.t.lat, best.t.lng, w.lat, w.lng)); live = true; }
      else if (onLine.length && onLine.every(t => progress(l.stops, t, truckMin(t) ?? now.min) > ti)) { w.done[l.id] = true; changed = true; log.push(`${w.name} ${l.name}：車已經過`); continue; }
    }
    if (eta == null) continue;
    if (eta < -5) { w.done[l.id] = true; changed = true; continue; }   // 表定時間早已過，不再通知
    log.push(`${w.name} ${l.name}：約 ${Math.round(eta)} 分${live ? '（即時）' : '（表定）'}`);
    if (eta <= (w.lead || 10)) {
      const lines = [
        '🚛 垃圾車快到了！',
        `📍 ${w.name}`,
        `🕒 ${eta < 1 ? '即將抵達' : `約 ${Math.round(eta)} 分鐘後（${hhmm(now.min + eta)}）`}`,
        `🚚 ${l.name}${car ? `・${car}` : ''}`,
        far != null ? `📏 車子目前距離約 ${far} 公尺` : (l.city === '臺北市' ? '⏱ 臺北市依表定時間推估' : ''),
        '',
        PAGE_URL
      ].filter(x => x !== '');
      try {
        await pushLine(env, lines.join('\n'));
        w.sent[l.id] = true; changed = true;
        log.push('已推播');
      } catch (e) { log.push(e.message); }
    }
  }
  if (changed) await putWatches(env, watches);
  return { active: active.length, log };
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);

    // ---- 提醒管理（需要 X-Watch-Key） ----
    if (url.pathname === '/watch' || url.pathname === '/test' || url.pathname === '/tick') {
      if (!env.WATCH_KEY || req.headers.get('X-Watch-Key') !== env.WATCH_KEY) return json({ error: '通行碼錯誤' }, 401);
      if (url.pathname === '/test') {
        try { await pushLine(env, '✅ 垃圾車提醒設定成功！之後垃圾車快到時會在這裡通知你。'); return json({ ok: true }); }
        catch (e) { return json({ error: e.message }, 500); }
      }
      if (url.pathname === '/tick') return json(await tick(env));
      const watches = await getWatches(env);
      if (req.method === 'GET') return json(watches);
      if (req.method === 'DELETE') { delete watches[url.searchParams.get('id')]; await putWatches(env, watches); return json({ ok: true }); }
      if (req.method === 'POST') {
        let body; try { body = await req.json(); } catch { return json({ error: '格式錯誤' }, 400); }
        const err = checkWatch(body); if (err) return json({ error: err }, 400);
        if (Object.keys(watches).length >= 10 && !watches[body.id]) return json({ error: '最多 10 個提醒' }, 400);
        watches[body.id] = {
          id: body.id, name: String(body.name).slice(0, 60), lat: +body.lat, lng: +body.lng,
          lead: Math.min(30, Math.max(3, +body.lead || 10)), repeat: !!body.repeat,
          lines: body.lines.map(l => ({ id: String(l.id), name: String(l.name || '').slice(0, 40), city: l.city === '臺北市' ? '臺北市' : '新北市', days: String(l.days || '1111111').slice(0, 7), target: +l.target, stops: l.stops.map(s => [+s[0], +s[1], +s[2], s[3] == null ? null : +s[3]]) })),
          day: twNow().date, sent: {}, done: {}
        };
        await putWatches(env, watches);
        return json({ ok: true });
      }
      return json({ error: '不支援' }, 405);
    }

    // ---- 即時位置代理（給網頁用，快取 30 秒） ----
    const target = url.searchParams.get('url');
    if (!target) return new Response('garbage-truck worker OK', { headers: CORS });
    if (!ALLOW.some(a => target.startsWith(a))) return new Response('不允許的網址', { status: 403, headers: CORS });
    const cache = caches.default;
    const key = new Request(target);
    let res = await cache.match(key);
    if (!res) {
      const up = await fetch(target, { headers: { 'User-Agent': 'garbage-truck-proxy' } });
      res = new Response(up.body, up);
      res.headers.set('Cache-Control', 'public, max-age=30');
      if (up.ok) ctx.waitUntil(cache.put(key, res.clone()));
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
    return res;
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env).then(r => { if (r.log.length) console.log(r.log.join(' | ')); }));
  }
};
