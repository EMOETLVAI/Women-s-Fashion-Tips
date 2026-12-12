// src/serve.mjs —— 本地预览（模拟 GitHub Pages 的子路径行为）
// 用法：node src/serve.mjs  → http://127.0.0.1:8080/pool/
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8080);
const ROOT = path.resolve('dist');
const cfg = JSON.parse(await readFile(path.resolve('config/pool.json'), 'utf8'));
const PREFIX = (process.env.POOL_BASE_PATH ?? cfg.site.basePath ?? '').replace(/\/$/, '') || '';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json'
};

createServer(async (req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (PREFIX && p.startsWith(PREFIX)) p = p.slice(PREFIX.length) || '/';
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end('forbidden'); return; }
  try {
    const s = await stat(file);
    if (s.isDirectory()) { res.writeHead(302, { Location: PREFIX + p + '/' }).end(); return; }
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    try {
      const buf = await readFile(path.join(ROOT, '404.html'));
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(buf);
    } catch {
      res.writeHead(404).end('not found');
    }
  }
}).listen(PORT, () => {
  console.log(`预览：http://127.0.0.1:${PORT}${PREFIX}/`);
  console.log(`（PREFIX=${PREFIX || '(root)'}，与 GitHub Pages 项目站路径一致）`);
});
