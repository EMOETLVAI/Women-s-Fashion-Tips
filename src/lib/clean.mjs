// src/lib/clean.mjs —— 正文净化 + 结构重建
// 作用：把"网页抓取残留"还原成可评估的正文，并重建 H2 结构。
// 注意：这是排版重建，不生成新内容；不改变原文事实。

const NAV_LINES = /^(home|uncategorized|back|menu|shop|blog|category|archives?|tags?|comments?|share|next|previous|read more|subscribe|sign in|log in|search)\s*$/i;
const DATE_LINE = /^(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2},?\s*\d{4}$/i;
const BY_LINE = /^by\s+[A-Z][A-Za-z .'-]{2,40}$/;
const SHARE_NOISE = /^(share this|related posts?|you may also like|leave a comment|accept cookies|subscribe to our newsletter).*$/i;
const TITLE_BRAND = /^.{10,140}\|\s*[A-Z][A-Za-z]{2,20}\s*$/;

/** 去掉网页抓取残留，返回干净正文（保留段落分隔） */
export function stripWebNoise(raw) {
  let t = String(raw || '').replace(/\r/g, '');
  const lines = t.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { out.push(''); continue; }
    if (i === 0 && TITLE_BRAND.test(line)) continue;          // 首行 "Title | Brand"
    if (NAV_LINES.test(line)) continue;                        // 导航词
    if (DATE_LINE.test(line)) continue;                        // 日期行
    if (BY_LINE.test(line)) continue;                          // 作者行
    if (SHARE_NOISE.test(line)) continue;                      // 分享/相关阅读
    if (TITLE_BRAND.test(line) && line.length < 150) continue; // 文中残留的站点标题
    out.push(line);
  }
  // 合并连续空行
  let text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

/** 把长文本按句子切成段落（源内容常常只有换行没有段落） */
function paragraphize(text, targetParas = 6) {
  const existing = text.split(/\n{2,}/).map((p) => p.replace(/\n/g, ' ').trim()).filter((p) => p.length > 20);
  if (existing.length >= targetParas) return existing;
  const sentences = text
    .replace(/\n+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z"'(])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (!sentences.length) return [text];
  const per = Math.max(2, Math.ceil(sentences.length / targetParas));
  const paras = [];
  for (let i = 0; i < sentences.length; i += per) {
    paras.push(sentences.slice(i, i + per).join(' '));
  }
  return paras;
}

/**
 * 结构重建：输出带 H2 的 markdown 子集，供质量门与渲染使用。
 * 每个 H2 用该段前 12 个词做小标题——这是"排版"，不是"创作"。
 */
export function rebuildStructure(text, { minH2 = 3, targetParas = 9 } = {}) {
  const paras = paragraphize(text, targetParas);
  if (!paras.length) return text;
  const md = [];
  const perSection = Math.max(1, Math.ceil(paras.length / Math.max(minH2, 1)));
  let sectionIdx = 0;
  for (let i = 0; i < paras.length; i++) {
    if (i % perSection === 0 && sectionIdx < Math.max(minH2, Math.ceil(paras.length / perSection))) {
      const head = paras[i].split(/\s+/).slice(0, 10).join(' ').replace(/[.,;:!?]+$/, '');
      md.push(`## ${head}`);
      sectionIdx++;
    }
    md.push(paras[i]);
    md.push('');
  }
  return md.join('\n').trim();
}

/** 社区帖：首帖作正文（不加 H2），其余作 "## Discussion" 下的列表 */
export function rebuildCommunity(title, comments) {
  const [op, ...rest] = comments;
  const md = [];
  if (op) {
    // 首帖就是正文，不应该被当成标题；这里只做分段落，不加 H2
    md.push(paragraphize(stripWebNoise(op), 3).join('\n\n'));
  }
  if (rest.length) {
    md.push('');
    md.push('## Discussion');
    md.push('');
    for (const c of rest) {
      const t = stripWebNoise(c).replace(/\n+/g, ' ').trim();
      if (t) md.push(`- ${t}`);
    }
  }
  return md.join('\n').trim();
}

/** 质量统计：净化前后对比 */
export function cleanStats(raw, cleaned) {
  const before = raw.length;
  const after = cleaned.length;
  return { before, after, removed: before - after, ratio: before ? Number(((before - after) / before).toFixed(3)) : 0 };
}
