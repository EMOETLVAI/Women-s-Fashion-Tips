// src/eval-dataset.mjs —— 对任意 ndjson 内容集跑同一套质量门，用于横向对比
// 用法：
//   node src/eval-dataset.mjs --in ../pipeline/data/clean.ndjson --label "采集素材"
//   node src/eval-dataset.mjs --in ../pipeline/data/qa-random.ndjson --label "随机槽位"
//   node src/eval-dataset.mjs --in ../pipeline/data/qa-constrained.ndjson --label "约束槽位"
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { scorePage } from './qa.mjs';
import { runQA } from './qa.mjs';
import { assignKeywords } from './lib/assign.mjs';
import { stripMarkup, slugify, lengthOf, simhash, tokenize, hamming } from './lib/text.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const inFile = arg('--in');
const label = arg('--label', path.basename(inFile || 'dataset'));
const cfg = JSON.parse(await readFile(path.resolve('config/pool.json'), 'utf8'));

const rows = (await readFile(path.resolve(inFile), 'utf8')).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

const pages = [];
for (const r of rows) {
  const body = r.body || '';
  if (lengthOf(stripMarkup(body)).words < 40) continue;
  const { primary, secondary } = assignKeywords(r.title || '', stripMarkup(body));
  pages.push({
    slug: slugify(`${r.id || ''}-${r.title || ''}`.slice(0, 60)) || `p${pages.length}`,
    title: r.title || '',
    cluster: 'all',
    body,
    primary, secondary,
    kind: r.kind === 'community' ? 'community' : 'article',
    meta: { comments: r.kind === 'community' ? 8 : 0 }
  });
}

const report = runQA(pages, cfg);
const avg = (k) => Number((report.pages.reduce((a, p) => a + (p.breakdown[k] || 0), 0) / Math.max(1, report.pages.length)).toFixed(1));

// 跨集合近重复：这批内容彼此之间的相似度分布
let nearPairs = 0, pairs = 0;
const hashes = pages.map((p) => simhash(tokenize(stripMarkup(p.body))));
for (let i = 0; i < hashes.length; i++) {
  for (let j = i + 1; j < hashes.length; j++) {
    pairs++;
    if (hamming(hashes[i], hashes[j]) <= 3) nearPairs++;
  }
}

const out = {
  label,
  file: inFile,
  pages: report.pages.length,
  grades: report.site.byGrade,
  indexableRate: Number(((report.site.byGrade.A + report.site.byGrade.B) / Math.max(1, report.pages.length)).toFixed(3)),
  avgScore: report.site.avgScore,
  nearDupRateInSet: Number((nearPairs / Math.max(1, pairs)).toFixed(4)),
  breakdown: {
    length: avg('length'), readability: avg('readability'), info: avg('info'),
    primary: avg('primary'), coverage: avg('coverage'), structure: avg('structure'),
    duplication: avg('duplication'), uniqueness: avg('uniqueness')
  },
  topFailures: (() => {
    const c = new Map();
    for (const p of report.pages) for (const g of p.gateFailed) {
      const k = g.split('(')[0];
      c.set(k, (c.get(k) || 0) + 1);
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ gate: k, count: v }));
  })(),
  sampleTitles: report.pages.slice(0, 5).map((p) => p.title)
};

await mkdir(path.resolve('out'), { recursive: true });
const safe = label.replace(/[^\w\u4e00-\u9fff-]/g, '');
await writeFile(path.resolve(`out/eval-${safe}.json`), JSON.stringify(out, null, 2), 'utf8');

console.log(`${label.padEnd(12)} 页数=${String(out.pages).padStart(4)}  A=${out.grades.A} B=${out.grades.B} C=${out.grades.C}  A+B=${(out.indexableRate * 100).toFixed(1)}%  均分=${out.avgScore}  集合内近重复=${(out.nearDupRateInSet * 100).toFixed(1)}%`);
