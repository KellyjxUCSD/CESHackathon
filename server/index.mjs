import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apartments } from '../public/js/apartments.js';
import { scrapeRents, fallbackPlans } from './rents.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(root, 'public');
const imageRequestHeaders = {
  'user-agent': 'Mozilla/5.0 (compatible; Rentwise floor-plan reader)',
  accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
};
try {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].trim();
  }
} catch { /* The map key is optional until .env is present. */ }
const port = Number(process.env.PORT || 5173);
const host = process.env.HOST || '0.0.0.0';
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png' };
types['.mjs'] = 'text/javascript';
types['.wasm'] = 'application/wasm';
const rentCache = new Map();
const pendingRents = new Map();
async function fetchRents(place) {
  const source = { id: place.id, source: place.website, sourceName: place.sourceName };
  try {
    const { plans } = await scrapeRents(place);
    return { ...source, fetchedAt: new Date().toISOString(), plans, priceUnavailable: !plans.some(item => item.low > 0) };
  } catch (error) {
    console.warn('Rent lookup failed', place.id, error.message);
    const plans = fallbackPlans(place);
    if (plans) return { ...source, plans, priceUnavailable: true };
    return { error: 'Live floor-plan pricing could not be loaded. Please try again or visit the property website.' };
  }
}

function currentRents(place) {
  const cached = rentCache.get(place.id);
  if (cached && Date.now() < cached.expires) return cached.body;
  if (!pendingRents.has(place.id)) {
    const request = fetchRents(place).then(body => {
      const ttl = body.error || body.priceUnavailable ? 15000 : 300000;
      rentCache.set(place.id, { expires: Date.now() + ttl, body });
      return body;
    }).finally(() => pendingRents.delete(place.id));
    pendingRents.set(place.id, request);
  }
  return pendingRents.get(place.id);
}

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
};
const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(requestUrl.pathname);
    if (pathname === '/api/maps-key') {
      json(res, 200, { key: process.env.GOOGLE_MAPS_API_KEY || '' });
      return;
    }
    if (pathname === '/api/floor-plan-image') {
      const id = requestUrl.searchParams.get('id') || '';
      const name = requestUrl.searchParams.get('plan') || '';
      const place = apartments.find(item => item.id === id);
      const selected = rentCache.get(id)?.body?.plans?.find(item => item.name === name);
      if (!place || !selected?.image) { res.writeHead(404).end('Floor plan image unavailable'); return; }
      let imageUrl;
      try {
        imageUrl = new URL(selected.image);
        if (!['http:', 'https:'].includes(imageUrl.protocol)) throw new Error('Unsupported protocol');
      } catch { res.writeHead(400).end('Invalid floor plan image'); return; }
      const image = await fetch(imageUrl, { headers: imageRequestHeaders, signal: AbortSignal.timeout(15000), redirect: 'follow' });
      const type = image.headers.get('content-type') || '';
      const size = Number(image.headers.get('content-length') || 0);
      if (!image.ok || !type.startsWith('image/') || size > 12 * 1024 * 1024) { res.writeHead(502).end('Could not read floor plan image'); return; }
      const bytes = Buffer.from(await image.arrayBuffer());
      if (bytes.length > 12 * 1024 * 1024) { res.writeHead(502).end('Floor plan image is too large'); return; }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
      res.end(bytes);
      return;
    }
    if (pathname === '/api/rents') {
      const place = apartments.find(item => item.id === requestUrl.searchParams.get('id'));
      if (!place) { json(res, 404, { error: 'That apartment is not on this map.' }); return; }
      json(res, 200, await currentRents(place));
      return;
    }
    if (['/roommate-split', '/roommate-split/', '/roommate-split/index.html'].includes(pathname)) {
      res.writeHead(308, { Location: '/#/calculator' }).end();
      return;
    }
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const roommateAsset = /^roommate-split\/(?:index\.html|app\.js|floor-plan\.js|style\.css|vendor\/(?:heic2any\.min\.js|(?:ocr|pdf)\/[\w.-]+\.(?:m?js|wasm|gz)))$/.test(relative);
    // Serve only public app files; never expose repository metadata or source documents.
    if (!roommateAsset && relative !== 'index.html' && !/^(?:js\/[a-zA-Z0-9_-]+\.js|css\/[a-zA-Z0-9_-]+\.css|assets\/[a-zA-Z0-9._-]+)$/.test(relative)) {
      res.writeHead(404).end('Not found'); return;
    }
    const file = path.join(roommateAsset ? root : publicRoot, relative);
    const content = await readFileAsync(file);
    res.writeHead(200, { 'Content-Type': `${types[path.extname(file)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(content);
  } catch { res.writeHead(404).end('Not found'); }
});
server.listen(port, host, () => console.log(`TritonRent is ready at http://localhost:${port}`));
