// src/lib/text.mjs —— 零依赖文本分析工具：分词 / 句切分 / SimHash / 事实计数
// 设计目标：中文优先，但英文也能跑；所有指标都能被第三方复算。

const CJK = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const CJK_SEQ = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;

/** 去掉 markdown 标记、HTML 标签、代码块，得到纯正文 */
export function stripMarkup(md) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_~`>]/g, '')
    .replace(/\r/g, '');
}

/** 中文按字符计，英文按词计 */
export function lengthOf(text) {
  const cjk = (text.match(CJK_SEQ) || []).join('').length;
  const nonCjk = text.replace(CJK_SEQ, ' ');
  const words = (nonCjk.match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) || []).length;
  return { cjkChars: cjk, words, total: cjk + words };
}

/** 句子切分：中文标点 + 英文标点 + 换行 */
export function splitSentences(text) {
  return text
    .split(/(?<=[。！？；!?;\n])|(?<=\.\s)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 平均句长（中文按字，英文按词，混排按 lengthOf 的 total） */
export function avgSentenceLen(text) {
  const sents = splitSentences(text);
  if (!sents.length) return 0;
  const total = sents.reduce((a, s) => a + Math.max(1, lengthOf(s).total), 0);
  return total / sents.length;
}

/** 标点密度：标点数 / 正文长度 */
export function punctuationDensity(text) {
  const puncts = (text.match(/[，。、；：！？“”‘’（）《》,.;:!?"'()\-—…]/g) || []).length;
  const len = Math.max(1, text.replace(/\s/g, '').length);
  return puncts / len;
}

/** 分词：中文 bigram + 英文/数字 token */
export function tokenize(text) {
  const tokens = [];
  const cjkSeqs = text.match(CJK_SEQ) || [];
  for (const seq of cjkSeqs) {
    if (seq.length === 1) tokens.push(seq);
    for (let i = 0; i < seq.length - 1; i++) tokens.push(seq.slice(i, i + 2));
  }
  const latin = text.replace(CJK_SEQ, ' ').match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) || [];
  for (const w of latin) tokens.push(w.toLowerCase());
  return tokens;
}

/** FNV-1a 64bit（BigInt），用于 SimHash 的特征哈希 */
export function fnv1a64(str) {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < str.length; i++) {
    h ^= BigInt(str.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h;
}

/** SimHash 64bit：返回 BigInt */
export function simhash(tokens) {
  const freq = new Map();
  for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
  const v = new Array(64).fill(0);
  for (const [t, w] of freq) {
    const h = fnv1a64(t);
    for (let i = 0; i < 64; i++) {
      const bit = (h >> BigInt(i)) & 1n;
      v[i] += bit === 1n ? w : -w;
    }
  }
  let out = 0n;
  for (let i = 0; i < 64; i++) if (v[i] > 0) out |= 1n << BigInt(i);
  return out;
}

export function hamming(a, b) {
  let x = a ^ b;
  let c = 0;
  while (x) {
    x &= x - 1n;
    c++;
  }
  return c;
}

export function simhashHex(h) {
  return h.toString(16).padStart(16, '0');
}

/** 词频表 */
export function termFreq(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
}

/**
 * 主词密度：主词完整字符串出现次数 / 正文字符数
 * 例：800 字里主词出现 6 次 → 0.0075（即每百字 0.75 次）
 * 注意：不区分大小写。"Bra" 出现在标题开头、"bra" 出现在句中，必须都算到。
 */
export function keywordDensity(text, keyword) {
  const t = String(text || "").toLowerCase();
  const len = Math.max(1, t.replace(/\s/g, '').length);
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = t.indexOf(kw, idx)) !== -1) {
    count++;
    idx += kw.length;
  }
  return count / len;
}

/** 辅词覆盖数：正文中出现了多少个不同的辅词（完整字符串匹配，不区分大小写） */
export function secondaryCoverage(text, secondary = []) {
  const t = String(text || "").toLowerCase();
  let hit = 0;
  for (const kw of secondary) {
    const k = String(kw || '').trim().toLowerCase();
    if (k && t.includes(k)) hit++;
  }
  return hit;
}

/**
 * 事实计数：数字 / 日期 / 型号 / 单位 / 百分比 / 货币
 * 这是"信息密度"和"不可替代性"的主要来源
 */
export function factStats(text) {
  const patterns = [
    /\d+(?:\.\d+)?\s*%/g,                                  // 百分比
    /\d{4}\s*[-/年]\s*\d{1,2}(?:\s*[-/月]\s*\d{1,2})?/g,     // 日期
    /(?:19|20)\d{2}\s*年/g,                                  // 年份
    /[¥$€£]\s*\d+(?:[.,]\d+)?/g,                             // 货币
    /\d+(?:\.\d+)?\s*(?:mm|cm|m|km|kg|g|ml|l|GB|TB|MB|GHz|MHz|W|V|A|h|min|s|天|小时|分钟|公斤|克|米|厘米|毫米)/gi,
    /\b[A-Z]{1,5}[-_]?\d{2,}\b/g,                            // 型号 A1234
    /\d+(?:\.\d+)?/g                                         // 裸数字
  ];
  const hits = new Set();
  let count = 0;
  for (const re of patterns) {
    const m = text.match(re) || [];
    for (const x of m) {
      hits.add(x.trim());
      count++;
    }
  }
  const tableCount = (text.match(/^\|.*\|$/gm) || []).length;
  const listCount = (text.match(/^\s*[-*+]\s+/gm) || []).length;
  const sourceRefs = (text.match(/(?:来源|source|据|参考|数据来自|引自)[：:\s]/gi) || []).length;
  return {
    factCount: count,
    uniqueFacts: hits.size,
    tableRows: tableCount,
    listItems: listCount,
    sourceRefs,
    uniqueness: (hits.size >= 3 ? 1 : 0) + (tableCount >= 3 ? 1 : 0) + (sourceRefs >= 1 ? 1 : 0)
  };
}

/** 结构统计 */
export function structureStats(md) {
  const h2 = (md.match(/^##\s+/gm) || []).length;
  const h3 = (md.match(/^###\s+/gm) || []).length;
  const paras = md
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith('#') && !p.startsWith('|') && !p.startsWith('-') && !p.startsWith('*'));
  const hasTable = /^\|.*\|$/m.test(md);
  const hasList = /^\s*[-*+]\s+/m.test(md);
  const faqHeading = /^##\s*.*(常见问题|FAQ|问答)/im.test(md);
  const faqCount = faqHeading
    ? (md.split(/^##\s*.*(?:常见问题|FAQ|问答).*$/im)[1] || '').split(/^###\s+/m).length - 1
    : 0;
  return { h2, h3, paraCount: paras.length, hasTable, hasList, faqCount: Math.max(0, faqCount) };
}

export function slugify(s) {
  const full = String(s)
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (full.length <= 72) return full || 'page';
  // 在词边界截断，避免出现 "...formal" → "...f" 这种半截词
  const cut = full.slice(0, 72);
  const lastDash = cut.lastIndexOf('-');
  return (lastDash > 30 ? cut.slice(0, lastDash) : cut).replace(/^-|-$/g, '');
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
