import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, STATUS_CODES } from 'node:http';
import { pathToFileURL } from 'node:url';
import { request } from './api.js';
import { realtime } from './realtime.js';
import { fail, openStore } from './state.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) fail(413, 'Body exceeds 64 KiB');
    chunks.push(chunk);
  }
  if (!size) return {};
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'Invalid JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Expected a JSON object');
  return data;
}

export function createHomey({ dir, token }) {
  if (!token || /\s/.test(token)) throw new Error('Set OPEN_HOMEY_TOKEN to a random secret without spaces');
  const expected = Buffer.from(token);
  function authenticate(value) {
    if (typeof value !== 'string') return false;
    const candidate = Buffer.from(value);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  const store = openStore(dir);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'");
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const url = URL.parse(req.url, 'http://localhost');
      if (!url) fail(400, 'Invalid URL');
      const path = url.pathname.replace(/\/$/, '') || '/';
      if (req.method === 'GET' && assets.has(path)) {
        const [file, type] = assets.get(path);
        const content = readFileSync(new URL('../public/' + file, import.meta.url));
        res.setHeader('Content-Type', type + '; charset=utf-8');
        return res.end(content);
      }
      res.setHeader('X-Homey-Id', store.state.id);
      if (req.method === 'GET' && path === '/api/manager/system/ping') {
        const id = url.searchParams.get('id');
        if (id !== null && id !== store.state.id) fail(404, 'Unknown server');
        return res.end('true');
      }
      const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization);
      if (!authenticate(bearer?.[1])) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        fail(401, 'Invalid or missing bearer token');
      }
      const body = await readBody(req);
      const result = request(store, req.method, path, body, events.publish);
      res.end(JSON.stringify(result ?? null));
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status ?? 500;
      res.statusCode = status;
      res.end(JSON.stringify({
        error: STATUS_CODES[status], error_description: status >= 500 ? 'Request failed' : error.message,
      }));
    }
  });
  const events = realtime(server, store.state.id, authenticate);
  return { server, close: events.close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    OPEN_HOMEY_TOKEN: token, OPEN_HOMEY_DATA: dir = './data',
    OPEN_HOMEY_HOST: host = '127.0.0.1', PORT = '4859',
  } = process.env;
  const app = createHomey({ dir, token });
  app.server.listen(Number(PORT), host, () => {
    console.log('open-homey listening on ' + host + ':' + app.server.address().port);
  });
  process.once('SIGINT', app.close);
  process.once('SIGTERM', app.close);
}
