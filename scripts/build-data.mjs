// 下載雙北垃圾車路線，整理成「每個行政區一個小檔案」放在 data/ 底下。
// 由 GitHub Actions 每天執行一次；網頁只讀這些靜態檔，不必每次向政府平台翻頁下載。
// 用法：node scripts/build-data.mjs
import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve('data');
const NT_ROUTE = 'https://data.ntpc.gov.tw/api/datasets/edc3ad26-8ae7-4916-a00b-bc6048d19bf8/json';
const TP_ROUTE = 'https://data.taipei/api/v1/dataset/a6e90031-7ec4-4089-afb5-361a4efe7202?scope=resourceAquire';
const TP_DAYS = '0110111'; // 臺北市週日、週三停收（日一二三四五六）
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const r5 = x => Math.round(+x * 1e5) / 1e5;

async function get(url, tries = 5) {
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(90000), headers: { 'User-Agent': 'garbage-truck-data-builder' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      console.warn(`  第 ${i} 次失敗 ${url}: ${e.message}`);
      if (i === tries) throw e;
      await sleep(3000 * i);
    }
  }
}

async function fetchNT() {
  let out = [], size = 1000;
  for (let page = 0; page < 300; page++) {
    const a = await get(`${NT_ROUTE}?page=${page}&size=${size}`);
    if (!Array.isArray(a)) throw new Error('新北回傳格式不符');
    out.push(...a);
    if (page === 0 && a.length < size && [100, 200, 250, 500].includes(a.length)) { size = a.length; continue; }
    if (a.length < size) break;
  }
  console.log(`新北市：${out.length} 筆清運點`);
  // 依路線分組；一條路線可能跨區，所以整條路線會放進它經過的每一區
  const lines = new Map();
  for (const r of out) {
    const lat = r5(r.latitude), lng = r5(r.longitude);
    if (!lat || !lng) continue;
    const id = String(r.lineid);
    if (!lines.has(id)) lines.set(id, { id, n: r.linename, c: '新北市', s: [] });
    const d = DAYS.map(dn => (r['garbage' + dn] === 'Y' || r['recycling' + dn] === 'Y' || r['foodscraps' + dn] === 'Y') ? '1' : '0').join('');
    const g = DAYS.map(dn => r['garbage' + dn] === 'Y' ? '1' : '0').join('');
    const rc = DAYS.map(dn => r['recycling' + dn] === 'Y' ? '1' : '0').join('');
    // 站：[站序, 名稱, 緯度, 經度, 表定時間, 收運日, 垃圾日, 回收日, 備註, 行政區]
    lines.get(id).s.push([+r.rank, r.name || '', lat, lng, r.time || '', d, g, rc, r.memo || '', r.city || '']);
  }
  return [...lines.values()];
}

async function fetchTP() {
  let raw = [];
  for (let off = 0; off < 100000; off += 1000) {
    const j = await get(`${TP_ROUTE}&limit=1000&offset=${off}`);
    const a = (j && j.result && j.result.results) || [];
    raw.push(...a);
    if (a.length < 1000 || raw.length >= (j.result.count || 0)) break;
  }
  console.log(`臺北市：${raw.length} 筆清運點`);
  const groups = new Map();
  for (const r of raw) {
    const id = `TP-${r['分隊']}-${r['路線']}-${r['車次']}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  const lines = [];
  for (const [id, list] of groups) {
    list.sort((a, b) => (+a['抵達時間'] - +b['抵達時間']) || (+a._id - +b._id));
    const s = list.map((r, i) => {
      const at = String(r['抵達時間'] ?? '').padStart(4, '0'), lv = String(r['離開時間'] ?? '').padStart(4, '0');
      return [i + 1, String(r['地點'] || '').replace(/^臺北市/, ''), r5(r['緯度']), r5(r['經度']),
        `${at.slice(0, 2)}:${at.slice(2)}`, TP_DAYS, TP_DAYS, TP_DAYS,
        `停留至 ${lv.slice(0, 2)}:${lv.slice(2)} · 車號 ${r['車號'] || ''}`, r['行政區'] || ''];
    }).filter(x => x[2] && x[3]);
    if (s.length) lines.push({ id, n: `${list[0]['路線']} ${list[0]['車次']}`, c: '臺北市', s });
  }
  return lines;
}

function byDistrict(city, lines) {
  const ds = new Map();
  for (const ln of lines) {
    ln.s.sort((a, b) => a[0] - b[0]);
    const touched = new Set(ln.s.map(x => x[9]).filter(Boolean));
    for (const d of touched) {
      if (!ds.has(d)) ds.set(d, { c: city, d, lines: [], box: [90, 180, -90, -180], n: 0 });
      const o = ds.get(d);
      o.lines.push(ln);
      for (const x of ln.s) if (x[9] === d) {
        o.n++;
        o.box = [Math.min(o.box[0], x[2]), Math.min(o.box[1], x[3]), Math.max(o.box[2], x[2]), Math.max(o.box[3], x[3])];
      }
    }
  }
  return [...ds.values()];
}

async function main() {
  await fs.mkdir(path.join(OUT, 'd'), { recursive: true });
  let old = { districts: [], sources: {} };
  try { old = JSON.parse(await fs.readFile(path.join(OUT, 'index.json'), 'utf8')); } catch {}

  const index = { updated: new Date().toISOString(), sources: {}, districts: [] };
  const jobs = [['新北市', 'nt', fetchNT, 10000], ['臺北市', 'tp', fetchTP, 1000]];
  for (const [city, key, fn, min] of jobs) {
    try {
      const lines = await fn();
      const count = lines.reduce((s, l) => s + l.s.length, 0);
      if (count < min) throw new Error(`只有 ${count} 筆，少於預期 ${min} 筆，不覆蓋舊資料`);
      const ds = byDistrict(city, lines);
      // 先刪掉這個市的舊檔
      for (const f of await fs.readdir(path.join(OUT, 'd'))) if (f.startsWith(city + '-')) await fs.unlink(path.join(OUT, 'd', f));
      for (const d of ds) {
        const file = `d/${city}-${d.d}.json`;
        await fs.writeFile(path.join(OUT, file), JSON.stringify({ c: city, d: d.d, lines: d.lines }));
        index.districts.push({ c: city, d: d.d, file, n: d.n, box: d.box });
      }
      index.sources[key] = { ok: true, stops: count, lines: lines.length, updated: index.updated };
      console.log(`${city}：${lines.length} 條路線、${ds.length} 區`);
    } catch (e) {
      console.error(`${city} 更新失敗，沿用舊資料：${e.message}`);
      index.districts.push(...old.districts.filter(x => x.c === city));
      index.sources[key] = { ...(old.sources[key] || {}), ok: false, error: e.message, tried: index.updated };
    }
  }
  if (!index.districts.length) throw new Error('沒有任何可用資料');
  // 路名索引：路名 → 有這條路的行政區，讓網頁只打路名也知道要讀哪幾區
  const roads = {};
  const ROAD = /^(.+?(?:路|街|大道|巷)(?:[0-9一二三四五六七八九十]+段)?)/;
  for (const x of index.districts) {
    const j = JSON.parse(await fs.readFile(path.join(OUT, x.file), 'utf8'));
    for (const ln of j.lines) for (const st of ln.s) {
      if (st[9] !== x.d) continue;
      const CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      const name = st[1].replace(/^(臺北市|新北市)?(..區)?/, '').replace(/\s/g, '').replace(/台/g, '臺')
        .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/([一二三四五六七八九十])段/g, (_, c) => CN[c] + '段');
      const m = ROAD.exec(name);
      if (!m) continue;
      const key = m[1];
      const id = x.c + x.d;
      (roads[key] = roads[key] || []).includes(id) || roads[key].push(id);
    }
  }
  await fs.writeFile(path.join(OUT, 'roads.json'), JSON.stringify(roads));
  console.log(`路名索引：${Object.keys(roads).length} 條`);
  await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));
  console.log('完成');
}
main().catch(e => { console.error(e); process.exit(1); });
