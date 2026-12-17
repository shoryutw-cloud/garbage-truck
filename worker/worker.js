// Cloudflare Worker：讓網頁能讀新北市即時車輛位置（加上跨網域標頭，並快取 30 秒）
// 部署後把網址填進 index.html 的 MY_PROXY，例如 'https://garbage-proxy.你的帳號.workers.dev/?url='
const ALLOW = ['https://data.ntpc.gov.tw/api/datasets/', 'https://data.taipei/api/'];

export default {
  async fetch(req, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const target = new URL(req.url).searchParams.get('url');
    if (!target || !ALLOW.some(a => target.startsWith(a))) return new Response('不允許的網址', { status: 403, headers: cors });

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
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  }
};
