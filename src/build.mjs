// src/build.mjs —— 蜘蛛池静态站构建
// 输入：data/entities.ndjson（由 pipeline/tools/stage4_export.py 生成）
// 输出：dist/ 静态站 + build-report.json
//
// 站点结构（刻意保持极小）：
//   /                      首页：主题入口（只列有 A/B 页的标签）
//   /topics/<slug>/           topic hub（分页，前 3 页 index，其余 noindex）
//   /<slug>/               内容页（A/B index，C noindex）
//   /about/                站内说明（信任基础）
//   /sitemap.xml           索引 + 分片
//   /robots.txt  /llms.txt  /<indexnow-key>.txt
import { readFile, writeFile, mkdir, rm, readdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { stripMarkup, escapeHtml, slugify, simhash, tokenize, lengthOf } from './lib/text.mjs';
import { stripWebNoise, rebuildStructure, rebuildCommunity } from './lib/clean.mjs';
import { assignKeywords, themeOf } from './lib/assign.mjs';
import { runQA } from './qa.mjs';

const ROOT = path.resolve('.');
const cfg = JSON.parse(await readFile(path.join(ROOT, 'config/pool.json'), 'utf8'));
const OUT = path.join(ROOT, cfg.build.out);
// 允许 CI 用环境变量覆盖站点地址，避免手动改 config
// 域名部分强制转小写：GitHub Actions 的 github.repository_owner 会保留用户名原始大小写
// （如 EMOETLVAI），但实际域名是 emoetlvai.github.io，canonical 里必须是小写。
const B = (process.env.POOL_BASE_PATH ?? cfg.site.basePath ?? '').replace(/\/$/, '');
const BASE = (process.env.POOL_BASE_URL ?? cfg.site.baseUrl ?? '')
  .replace(/\/$/, '')
  .replace(/^(https?:\/\/)([^/]+)/, (m, proto, host) => proto + host.toLowerCase());
const url = (p) => `${BASE}${p.startsWith('/') ? p : '/' + p}`;
const href = (p) => `${B}${p.startsWith('/') ? p : '/' + p}`;

// ---------- markdown 规范化 ----------
// LLM 输出的 Markdown 结构不稳定：可能出现 "## ## Title"、用 # 当小节、
// 同一句标题写成两个 H2。渲染前统一清洗一遍，保证输出结构一致。
function normalizeMd(md) {
  let s = String(md || '');
  // ① 行首重复井号："## ## X" -> "## X"
  s = s.replace(/^(#{1,6})[\s#]+/gm, (m, h) => h + ' ');
  // ② 层级归一：1-3 个 # 都当小节（##），4 个以上当子标题（###）
  s = s.replace(/^(#{1,6})\s+(.+)$/gm, (m, h, t) => (h.length <= 3 ? '## ' : '### ') + t.trim());
  // ③ 去掉重复的小节标题
  const seen = new Set();
  const out = [];
  for (const ln of s.split('\n')) {
    if (ln.startsWith('## ')) {
      const k = ln.slice(3).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 25);
      if (k && seen.has(k)) continue;
      seen.add(k);
    }
    out.push(ln);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------- markdown 子集渲染 ----------
function md2html(md) {
  const lines = md.split(/\r?\n/);
  const out = [];
  let inList = false, inTable = false, rows = [];
  const flushList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const flushTable = () => {
    if (!inTable) return;
    if (rows.length) {
      const cells = (r) => r.split('|').slice(1, -1).map((c) => c.trim());
      out.push('<table><thead><tr>' + cells(rows[0]).map((c) => `<th>${escapeHtml(c)}</th>`).join('') + '</tr></thead><tbody>');
      for (const r of rows.slice(1)) {
        if (/^\|[\s:|-]+\|$/.test(r)) continue;
        out.push('<tr>' + cells(r).map((c) => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>');
      }
      out.push('</tbody></table>');
    }
    rows = []; inTable = false;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\|.*\|$/.test(line.trim())) { if (!inTable) { flushList(); inTable = true; } rows.push(line.trim()); continue; }
    flushTable();
    if (!line.trim()) { flushList(); continue; }
    if (/^###\s+/.test(line)) { flushList(); out.push(`<h3>${escapeHtml(line.replace(/^###\s+/, ''))}</h3>`); continue; }
    if (/^##\s+/.test(line)) { flushList(); out.push(`<h2>${escapeHtml(line.replace(/^##\s+/, ''))}</h2>`); continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${escapeHtml(line.replace(/^\s*[-*+]\s+/, ''))}</li>`);
      continue;
    }
    flushList();
    out.push(`<p>${escapeHtml(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`);
  }
  flushList(); flushTable();
  return out.join('\n');
}

// ---------- 页面模板 ----------
const CSS = `
:root{--fg:#191919;--muted:#6b6b6b;--line:#e6e6e6;--accent:#0b6bcb;--bg:#fff}
*{box-sizing:border-box}
body{margin:0;font:16px/1.7 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--fg);background:var(--bg)}
.wrap{max-width:720px;margin:0 auto;padding:20px 18px 56px}
header.site{border-bottom:1px solid var(--line);padding:12px 0;margin-bottom:22px;display:flex;justify-content:space-between;align-items:center}
header.site a{color:var(--fg);text-decoration:none;font-weight:700}
header.site nav a{font-weight:400;font-size:14px;color:var(--muted);margin-left:14px}
nav.crumb{font-size:13px;color:var(--muted);margin-bottom:16px}
nav.crumb a{color:var(--muted)}
h1{font-size:25px;line-height:1.3;margin:0 0 12px}
.lead{font-size:17px;color:#333;border-left:3px solid var(--accent);padding-left:12px;margin:0 0 22px}
h2{font-size:18px;margin:28px 0 8px}
h3{font-size:16px;margin:20px 0 6px}
table{border-collapse:collapse;width:100%;margin:14px 0;font-size:14px}
th,td{border:1px solid var(--line);padding:7px 9px;text-align:left}
th{background:#fafafa}
ul{padding-left:20px}
li{margin:3px 0}
.meta{font-size:13px;color:var(--muted);margin-top:32px;border-top:1px solid var(--line);padding-top:10px}
.outbound{font-size:14px;color:var(--muted);margin:22px 0 0}
.outbound a{color:var(--accent)}
.related{margin-top:26px;padding:14px 16px;background:#fafafa;border-radius:6px}
.related h2{margin:0 0 8px;font-size:15px}
.related a{display:block;margin:5px 0;color:var(--accent);text-decoration:none}
.hub-list{list-style:none;padding:0}
.hub-list li{border-bottom:1px solid var(--line);padding:10px 0}
.hub-list a{color:var(--fg);text-decoration:none;font-weight:600}
.hub-list .sub{font-size:13px;color:var(--muted)}
.pager{margin-top:22px;display:flex;gap:12px;font-size:14px}
footer.site{margin-top:44px;font-size:13px;color:var(--muted);border-top:1px solid var(--line);padding-top:12px}
.noindex{font-size:12px;color:#b33;margin-bottom:10px}
`;

function page({ title, desc, canonical, robots, crumb, body, jsonLd, related, notice }) {
  // notice：是否显示"本页不参与索引"的提示。
  // 默认跟随 robots，但 404 页要显式传 false —— 那是错误页，不该说"存在用于站点结构"。
  const showNotice = notice === undefined ? robots.includes('noindex') : notice;
  const v = cfg.site.verification || {};
  return `<!DOCTYPE html>
<html lang="${cfg.site.lang || 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta name="robots" content="${robots}">
<link rel="canonical" href="${canonical}">
${v.google ? `<meta name="google-site-verification" content="${escapeHtml(v.google)}">` : ''}
${v.bing ? `<meta name="msvalidate.01" content="${escapeHtml(v.bing)}">` : ''}
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
<style>${CSS}</style>
</head>
<body><div class="wrap">
<header class="site">
  <a href="${href('/')}">${escapeHtml(cfg.site.name)}</a>
  <nav><a href="${href('/about/')}">About</a></nav>
</header>
${crumb ? `<nav class="crumb">${crumb}</nav>` : ''}
${showNotice ? '<p class="noindex">This page is not indexed; it exists for site structure.</p>' : ''}
${body}
${related || ''}
<footer class="site"><p>${escapeHtml(cfg.site.name)} — content updated ${new Date().toISOString().slice(0, 10)}</p></footer>
</div></body></html>`;
}

// ---------- 出站链接：把权重/爬虫导向站群或主站 ----------
// 三条硬规则（来自 docs/03 的配额表）：
//   ① 每页最多 1 条，只在正文上下文，不放页脚
//   ② 只在主题匹配时出现（cluster 命中），不做全站挂链
//   ③ 锚文本按页面哈希确定性轮换，避免全站同一个锚文本（那是明显的操纵特征）
function outboundFor(entity) {
  const cfgOut = cfg.build.outbound;
  if (!cfgOut?.enabled) return null;
  const targets = (cfgOut.targets || []).filter((t) => (t.clusters || []).includes(entity.cluster));
  if (!targets.length) return null;
  // 用 slug 的字符和做确定性选择，保证每次构建结果一致
  const sum = [...entity.slug].reduce((a, c) => a + c.charCodeAt(0), 0);
  const t = targets[sum % targets.length];

  // ratio(0-1)：只有这一比例的页面才输出链接。
  // 为什么要限流：290 篇文章若每篇都指向同一个电商域名，等于 290 条定向外链，
  // 是典型的链接操控特征。30% 左右既能帮主站被尽早发现，又不形成密集模式。
  const ratio = t.ratio ?? cfgOut.ratio ?? 1;
  if (ratio < 1 && (sum % 1000) / 1000 >= ratio) return null;

  // 锚文本按哈希轮换：品牌词、品类词、自然描述混用，避免全站同一锚文本
  const anchors = t.anchors?.length ? t.anchors : [t.label || 'related'];
  return { url: t.url, anchor: anchors[sum % anchors.length], label: t.label };
}

function outboundHtml(o) {
  if (!o) return '';
  const rel = o.label === 'main-site' ? 'noopener' : 'noopener nofollow';
  return `<p class="outbound">Related outside this site: <a href="${o.url}" rel="${rel}" target="_blank">${escapeHtml(o.anchor)}</a></p>`;
}

// ---------- 1) 读取与清洗 ----------
const rawEntities = (await readFile(path.join(ROOT, 'data/entities.ndjson'), 'utf8'))
  .split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

const entities = [];
let droppedEmpty = 0;
let droppedOffTopic = 0;

// 主题相关性：池子必须聚焦，混入跑题内容会让整站主题漂移（站点级质量信号）
const CORE_TOPIC = /(bra|bralette|underwire|underwear|lingerie|shapewear|bodysuit|corset|nipple|cleavage|bust|cup size|dress|skirt|slip dress|tights|panty|panties|thong|bikini|swimwear|seamless|wedding|bride|bridesmaid|gown|formal|dress code|guest|petite|hem|midi|maxi)/i;
// 采集源里混进来的泛 SEO 内容（收纳规则、网络用语、身材偏好），与产品无关
const OFF_TOPIC = /(declutter|packing (rule|list|tips)|5 4 3 2 1|gen z|emoji|what does .{0,20}mean|body shape (do|does) men|rarest .{0,15}(body|eye|hair)|least attractive (eye|hair|body)|unhealthiest body|prettiest (eye|hair)|what colou?r makes you look|layer \d|3 layer rule|tuck(ing)?\b|hide the dick|\bmtf\b|transfem|\bpenis\b|belly fat|weight loss|slimmer|look thinner|\bcolor rule|\bwardrobe rule|\d+[- ]\d+[- ]\d+ rule|breast size (do|does) men|what size breasts|female body shape|what happens if you.{0,10}for a month)/i;
for (const e of rawEntities) {
  const lines = (e.lines || []).filter((x) => x && x.trim());
  // 已经是成品正文（stage3 生成的文章）就直接用 body，不再重建结构
  const hasBody = typeof e.body === 'string' && e.body.trim().length > 200;
  if (!lines.length && !hasBody) { droppedEmpty++; continue; }
  const isCommunity = e.kind === 'community';
  const body = normalizeMd(hasBody
    ? e.body
    : (isCommunity
        ? rebuildCommunity(e.title, lines)
        : rebuildStructure(stripWebNoise(lines.join('\n')), { minH2: 3, targetParas: 9 })));
  const plain = stripMarkup(body);
  if (lengthOf(plain).words < 60) { droppedEmpty++; continue; }
  // 明显无意义的标题（残缺问句、纯虚词）不生成页面
  const titleWords = e.title.toLowerCase().match(/[a-z][a-z'-]+/g) || [];
  if (titleWords.length <= 3 || /^(what does|what is|what are)\b[\s\w?.-]{0,20}\b(mean|this|that|it)\b[\s?.-]*$/i.test(e.title.trim())) {
    droppedEmpty++; continue;
  }
  // 主题净化：跑题内容直接剔除，不硬塞进站点
  if (OFF_TOPIC.test(e.title) || !CORE_TOPIC.test(`${e.title} ${plain.slice(0, 600)}`)) {
    droppedOffTopic++; continue;
  }
  const { primary, secondary } = assignKeywords(e.title, plain);
  entities.push({
    id: e.id, source: e.source_file, kind: e.kind, title: e.title,
    slug: slugify(`${e.title}`.slice(0, 70)) || e.id,
    body, primary, secondary,
    theme: themeOf(e.title),
    comments: isCommunity ? lines.length : 0,
    meta: { mergedFrom: e.merged_from || 1, lines: lines.length, factCount: e.fact_count || 0 }
  });
}
// slug 去重
const seenSlug = new Map();
for (const e of entities) {
  const n = seenSlug.get(e.slug) || 0;
  seenSlug.set(e.slug, n + 1);
  if (n > 0) e.slug = `${e.slug}-${n + 1}`;
}

// ---------- 2) 主题分组（一级 hub）----------
// 为什么用大类而不是关键词标签：63 个页面分到 26 个标签，每簇只剩 1-5 篇，
// hub 页会因为链接太少而变成薄内容页。5 个大类每个 10-20 篇，才是有效聚合。
function groupOf(title) {
  const t = title.toLowerCase();
  if (/\b(under|underneath)\b/.test(t) && /\b(wear|wearing|put)\b/.test(t)) return 'What to wear under';
  if (/(dress|skirt|slip|wedding|midi|gown)/.test(t)) return 'Dresses & skirts';
  if (/(bra|bralette|underwire|cup|bust|cleavage|nipple|strapless|bandeau)/.test(t)) return 'Bra fit & style';
  if (/(shapewear|bodysuit|corset|underwear|panty|panties|thong|seamless|tape)/.test(t)) return 'Shapewear & underwear';
  return 'Care & sizing';
}

const groupOrder = ['Bra fit & style', 'Dresses & skirts', 'What to wear under', 'Shapewear & underwear', 'Care & sizing'];
for (const e of entities) {
  e.cluster = groupOf(e.title);
  e.clusterSlug = slugify(e.cluster);
}

// ---------- 3) 质量门 ----------
const qaPages = entities.map((e) => ({
  slug: e.slug, title: e.title, cluster: e.cluster, body: e.body,
  primary: e.primary, secondary: e.secondary,
  kind: e.kind, meta: { comments: e.comments, factCount: e.meta?.factCount || 0 }
}));
const report = runQA(qaPages, cfg);
const bySlug = new Map(report.pages.map((r) => [r.slug, r]));
for (const e of entities) e.qa = bySlug.get(e.slug);

// ---------- 4) 渲染 ----------
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

// 只保留有实质内容的 hub（≥3 篇可索引）。hub 太碎会让每个簇只剩 1-2 条链接，
// 既没有主题聚合价值，也撑不起簇内互链。
const MIN_HUB_POSTS = 3;
const hubTags = groupOrder
  .map((name) => {
    const posts = entities.filter((e) => e.cluster === name && e.qa.policy.inSitemap);
    return { word: name, slug: slugify(name), posts };
  })
  .filter((t) => t.posts.length >= MIN_HUB_POSTS)
  .sort((a, b) => b.posts.length - a.posts.length);
const hubByWord = new Map(hubTags.map((t) => [t.word, t]));

const inSitemap = [];
const now = new Date().toISOString().slice(0, 10);

// 4.1 内容页
for (const e of entities) {
  const q = e.qa;
  if (!q.policy.inSitemap) continue;   // C 级不生成：没有内链指向它，生成了就是孤儿页
  const hubTag = hubByWord.get(e.cluster) || null;
  const siblings = entities
    .filter((x) => x.cluster === e.cluster && x.slug !== e.slug && x.qa.policy.inSitemap)
    .slice(0, cfg.build.relatedPerPost);

  const rel = [];
  if (hubTag) rel.push(`<a href="${href(`/topics/${hubTag.slug}/`)}">All ${escapeHtml(hubTag.word)} guides</a>`);
  for (const s of siblings) rel.push(`<a href="${href(`/${s.slug}/`)}">${escapeHtml(s.title)}</a>`);
  const relatedHtml = rel.length ? `<div class="related"><h2>Related</h2>${rel.join('')}</div>` : '';

  const lead = stripMarkup(e.body).slice(0, 160);
  const jsonLd = e.kind === 'article'
    ? { '@context': 'https://schema.org', '@type': 'Article', headline: e.title, description: lead, inLanguage: 'en', dateModified: now, mainEntityOfPage: url(`/${e.slug}/`) }
    : { '@context': 'https://schema.org', '@type': 'DiscussionForumPosting', headline: e.title, description: lead, inLanguage: 'en', mainEntityOfPage: url(`/${e.slug}/`) };

  const html = page({
    title: `${e.title} | ${cfg.site.name}`,
    desc: lead.replace(/\s+/g, ' ').slice(0, 155),
    canonical: url(`/${e.slug}/`),
    robots: q.policy.robots,
    crumb: `<a href="${href('/')}">Home</a> / ${hubTag ? `<a href="${href(`/topics/${hubTag.slug}/`)}">${escapeHtml(hubTag.word)}</a> / ` : ''}${escapeHtml(e.title.slice(0, 60))}`,
    body: `<h1>${escapeHtml(e.title)}</h1>\n<p class="lead">${escapeHtml(lead)}</p>\n${md2html(e.body)}\n${outboundHtml(outboundFor(e))}\n<p class="meta">Updated ${now} · Grade ${q.grade}${e.comments ? ` · ${e.comments} replies` : ''}</p>`,
    jsonLd, related: relatedHtml
  });
  await mkdir(path.join(OUT, e.slug), { recursive: true });
  await writeFile(path.join(OUT, e.slug, 'index.html'), html, 'utf8');
  if (q.policy.inSitemap) inSitemap.push({ loc: url(`/${e.slug}/`), priority: q.policy.sitemapPriority });
}

// 4.2 标签 hub（分页）
for (const t of hubTags) {
  const posts = t.posts;
  const per = cfg.build.postsPerHubPage;
  const pageCount = Math.ceil(posts.length / per);
  for (let p = 1; p <= pageCount; p++) {
    const slice = posts.slice((p - 1) * per, p * per);
    const indexPath = p <= cfg.build.maxHubIndexPages;
    const loc = p === 1 ? `/topics/${t.slug}/` : `/topics/${t.slug}/page/${p}/`;
    const list = slice.map((e) => `<li><a href="${href(`/${e.slug}/`)}">${escapeHtml(e.title)}</a><div class="sub">${escapeHtml(e.primary)}${e.comments ? ` · ${e.comments} replies` : ''}</div></li>`).join('');
    const pager = [];
    if (p > 1) pager.push(`<a href="${href(p === 2 ? `/topics/${t.slug}/` : `/topics/${t.slug}/page/${p - 1}/`)}">← Previous</a>`);
    if (p < pageCount) pager.push(`<a href="${href(`/topics/${t.slug}/page/${p + 1}/`)}">Next →</a>`);
    const html = page({
      title: `${t.word} — all guides (${p}/${pageCount}) | ${cfg.site.name}`,
      desc: `All ${posts.length} guides about ${t.word}.`,
      canonical: url(loc),
      robots: indexPath ? 'index,follow' : 'noindex,follow',
      crumb: `<a href="${href('/')}">Home</a> / ${escapeHtml(t.word)}`,
      body: `<h1>${escapeHtml(t.word)}</h1><p class="lead">${posts.length} guides on ${escapeHtml(t.word)}.</p><ul class="hub-list">${list}</ul>${pager.length ? `<div class="pager">${pager.join('')}</div>` : ''}`,
      jsonLd: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: t.word, inLanguage: 'en' }
    });
    const dir = p === 1 ? path.join(OUT, 'topics', t.slug) : path.join(OUT, 'topics', t.slug, 'page', String(p));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), html, 'utf8');
    if (indexPath) inSitemap.push({ loc: url(loc), priority: 0.6 });
  }
}

// 4.3 首页
const hubList = hubTags
  .map((t) => `<li><a href="${href(`/topics/${t.slug}/`)}">${escapeHtml(t.word)}</a><div class="sub">${t.posts.length} guides</div></li>`)
  .join('');
const latest = entities
  .filter((e) => e.qa.policy.inSitemap && e.qa.grade === 'A')
  .slice(0, 12)
  .map((e) => `<li><a href="${href(`/${e.slug}/`)}">${escapeHtml(e.title)}</a></li>`)
  .join('');
await writeFile(path.join(OUT, 'index.html'), page({
  title: cfg.site.name,
  desc: cfg.site.description,
  canonical: url('/'),
  robots: 'index,follow',
  crumb: '',
  body: `<h1>${escapeHtml(cfg.site.name)}</h1><p class="lead">${escapeHtml(cfg.site.description)}</p><h2>Topics</h2><ul class="hub-list">${hubList}</ul><h2>Most complete answers</h2><ul class="hub-list">${latest}</ul>`,
  jsonLd: { '@context': 'https://schema.org', '@type': 'WebSite', name: cfg.site.name, inLanguage: 'en' }
}), 'utf8');
inSitemap.unshift({ loc: url('/'), priority: 1.0 });

// 4.4 About（信任基础，必须放真实信息）
await mkdir(path.join(OUT, 'about'), { recursive: true });
await writeFile(path.join(OUT, 'about', 'index.html'), page({
  title: `About | ${cfg.site.name}`,
  desc: `About ${cfg.site.name}`,
  canonical: url('/about/'),
  robots: 'index,follow',
  crumb: `<a href="${href('/')}">Home</a> / About`,
  body: `<h1>About</h1>
<p class="lead">${escapeHtml(cfg.site.name)} collects practical answers about bras, underwear and what to wear under different outfits.</p>
<h2>What this site is</h2>
<p>A reference collection. Each page answers one specific question with the details that matter: fabric, fit, occasion, and what actually works.</p>
<h2>How content is produced</h2>
<p>Questions come from real search queries and community discussions. Answers are written and reviewed by hand; nothing is auto-published without review.</p>
<h2>Contact</h2>
<p>Replace this line with a real, monitored email address before launch.</p>`
}), 'utf8');
inSitemap.push({ loc: url('/about/'), priority: 0.5 });

// 4.5 sitemap
const chunks = [];
for (let i = 0; i < inSitemap.length; i += 50000) chunks.push(inSitemap.slice(i, i + 50000));
for (let i = 0; i < chunks.length; i++) {
  const body = chunks[i].map((u) => `  <url><loc>${u.loc}</loc><lastmod>${now}</lastmod><priority>${u.priority.toFixed(1)}</priority></url>`).join('\n');
  await writeFile(path.join(OUT, `sitemap-${i + 1}.xml`),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`, 'utf8');
}
await writeFile(path.join(OUT, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${chunks.map((_, i) => `  <sitemap><loc>${url(`/sitemap-${i + 1}.xml`)}</loc><lastmod>${now}</lastmod></sitemap>`).join('\n')}\n</sitemapindex>\n`, 'utf8');

// 4.6 robots.txt
// 注意：不要在这里列 C 级页面的 URL。用 "#" 注释对爬虫没有任何作用
// （要屏蔽得写 Disallow:），只会把内部质量分级信息暴露在公开文件里、
// 并让 robots.txt 臃肿。C 级页面本来就没有生成文件，访问是 404，不需要额外处理。
// 变量 noindexed 保留，供后面的构建报告统计使用。
const noindexed = entities.filter((e) => !e.qa.policy.inSitemap).map((e) => `/${e.slug}/`);
await writeFile(path.join(OUT, 'robots.txt'), [
  'User-agent: *',
  'Allow: /',
  'Disallow: /*?q=',
  'Disallow: /*?sort=',
  '',
  `Sitemap: ${url('/sitemap.xml')}`,
  ''
].join('\n'), 'utf8');

// 4.7 llms.txt
const llms = [
  `# ${cfg.site.name}`, '',
  `> ${cfg.site.description}`, '',
  '## Sections', '',
  ...hubTags
    .map((t) => `- [${t.word}](${url(`/topics/${t.slug}/`)}): ${t.posts.length} guides`),
  '', '## Notes', '',
  '- Each page answers one question directly in the opening lines.',
  '- Community pages include the original discussion replies.', ''
].join('\n');
await writeFile(path.join(OUT, 'llms.txt'), llms, 'utf8');

// 4.8 IndexNow key
if (cfg.site.indexNowKey) {
  await writeFile(path.join(OUT, `${cfg.site.indexNowKey}.txt`), cfg.site.indexNowKey, 'utf8');
}

// 4.9 404 + .nojekyll（GitHub Pages 用 Jekyll 时会忽略带下划线的路径）
await writeFile(path.join(OUT, '404.html'), page({
  title: 'Page not found',
  desc: 'Page not found',
  canonical: url('/404.html'),
  robots: 'noindex,follow',
  notice: false,
  crumb: '',
  body: `<h1>Page not found</h1><p><a href="${href('/')}">Back to home</a></p>`
}), 'utf8');
await writeFile(path.join(OUT, '.nojekyll'), '', 'utf8');

// 4.11 搜索引擎验证文件：用户会把 google<hash>.html / BingSiteAuth.xml 传到仓库根目录，
// 但线上部署的是 dist/，所以必须复制进产物，否则访问是 404。
try {
  const rootFiles = await readdir(ROOT);
  for (const f of rootFiles) {
    if (/^google[0-9a-f]+\.html$/i.test(f) || f === 'BingSiteAuth.xml') {
      await copyFile(path.join(ROOT, f), path.join(OUT, f));
      console.log('[verify] 复制验证文件:', f);
    }
  }
} catch (e) {
  console.log('[verify] 复制验证文件跳过:', e.message);
}

// 4.10 搜索引擎验证文件（文件方式，比 meta 标签更省事）
// Google 给的是一个 google<hash>.html 文件名，内容固定；Bing 给 BingSiteAuth.xml。
const ver = cfg.site.verification || {};
if (ver.googleFile && ver.googleFileContent) {
  await writeFile(path.join(OUT, ver.googleFile), ver.googleFileContent, 'utf8');
  console.log(`[verify] 生成 Google 验证文件: ${ver.googleFile}`);
}
if (ver.bingFile && ver.bingFileContent) {
  await writeFile(path.join(OUT, ver.bingFile), ver.bingFileContent, 'utf8');
  console.log(`[verify] 生成 Bing 验证文件: ${ver.bingFile}`);
}

// ---------- 5) 构建报告 ----------
const buildReport = {
  builtAt: new Date().toISOString(),
  config: { baseUrl: BASE, basePath: B },
  input: { rawEntities: rawEntities.length, droppedEmpty, droppedOffTopic, usable: entities.length },
  qa: report.site,
  groups: hubTags.map((t) => ({ name: t.word, posts: t.posts.length })),
  sitemapUrls: inSitemap.length,
  noindexPages: noindexed.length,
  indexNowUrls: entities.filter((e) => e.qa.policy.submitIndexNow).map((e) => url(`/${e.slug}/`)),
  byTheme: entities.reduce((a, e) => { a[e.theme] = (a[e.theme] || 0) + 1; return a; }, {})
};
await writeFile(path.join(ROOT, 'build-report.json'), JSON.stringify(buildReport, null, 2), 'utf8');

console.log('=== 构建完成 ===');
console.log(`输入 ${rawEntities.length} 条 → 丢弃空/过短 ${droppedEmpty} → 可用 ${entities.length}`);
console.log(`分级：A=${report.site.byGrade.A} B=${report.site.byGrade.B} C=${report.site.byGrade.C}`);
console.log(`进 sitemap：${report.site.indexable}　IndexNow 候选：${report.site.indexNow}　noindex：${noindexed.length}`);
console.log(`主题 hub：${hubTags.length} 个（每个 ≥${MIN_HUB_POSTS} 篇）`);
console.log(`  分布：${hubTags.map((t) => `${t.word}=${t.posts.length}`).join('  ')}`);
console.log(`sitemap URL：${inSitemap.length}`);
console.log(`输出：${OUT}`);
