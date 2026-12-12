// src/indexnow.mjs —— 只提交 A 级页面的 IndexNow 客户端
// 用法：node src/indexnow.mjs --dry-run
//       node src/indexnow.mjs
// 说明：
//   - 单请求最多 10000 URL
//   - 提交计入抓取配额，所以只提交 A 级（质量门已判定）
//   - 密钥文件由 build.mjs 生成到 dist/<key>.txt，部署后可公开访问
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_PER_REQUEST = 10000;
const MIN_INTERVAL_MS = 5 * 60 * 1000;

const dryRun = process.argv.includes('--dry-run');
const cfg = JSON.parse(await readFile(path.resolve('config/pool.json'), 'utf8'));
const report = JSON.parse(await readFile(path.resolve('build-report.json'), 'utf8'));
const key = cfg.site.indexNowKey;

if (!key) {
  console.error('config/pool.json 里的 site.indexNowKey 为空。');
  console.error('生成方法：任意 8-128 位 [a-z0-9-] 字符串（推荐 UUID 去横线），填进 config 后重建。');
  process.exit(1);
}

const base = report.config.baseUrl.replace(/\/$/, '');
const urls = report.indexNowUrls || [];

console.log('=== IndexNow 提交计划 ===');
console.log(`A 级页面：${urls.length}`);
console.log(`端点：${ENDPOINT}`);
console.log(`密钥文件需可访问：${base}/${key}.txt`);

if (!urls.length) { console.log('没有需要提交的 URL。'); process.exit(0); }

// 去抖：5 分钟内提交过的跳过
const statePath = path.resolve('.indexnow-state.json');
let state = {};
try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch { /* 首次 */ }
const now = Date.now();
const todo = urls.filter((u) => now - (state[u] || 0) >= MIN_INTERVAL_MS);
console.log(`去抖后待提交：${todo.length}`);

const batches = [];
for (let i = 0; i < todo.length; i += MAX_PER_REQUEST) batches.push(todo.slice(i, i + MAX_PER_REQUEST));

if (dryRun) {
  console.log('\n[dry-run] payload：');
  console.log(JSON.stringify({ host: new URL(base).host, key, keyLocation: `${base}/${key}.txt`, urlList: batches[0]?.slice(0, 10) || [] }, null, 2));
  console.log(`  ...（本批共 ${batches[0]?.length || 0} 个 URL）`);
  process.exit(0);
}

for (const batch of batches) {
  const payload = { host: new URL(base).host, key, keyLocation: `${base}/${key}.txt`, urlList: batch };
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload)
  });
  console.log(`[${res.status}] ${batch.length} URL`);
  if (res.status === 200 || res.status === 202) {
    for (const u of batch) state[u] = Date.now();
  } else {
    console.log(await res.text());
  }
  await writeFile(statePath, JSON.stringify(state, null, 2), 'utf8');
  await new Promise((r) => setTimeout(r, 1500));
}
console.log(`状态已写入 ${statePath}`);
