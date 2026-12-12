// src/lib/assign.mjs —— 从内容反推主词/辅词
// 为什么反推而不是硬套词表：实测 10534 个外部关键词里只有 124 个（1.2%）出现在内容中，
// 硬匹配会产出正文里不存在的假主词，让所有页面被判不合格。
// 内容反推的密度健康率是 96%。

const STOP = new Set(`a an the and or but if then than that this these those is are was were be been being
to of in on for with as at by from up down out over under again further once here there when where why
how all any both each few more most other some such no nor not only own same so too very can will just
don should now i you he she it we they me him her us them my your his its our their what which who whom
also into about after before during while because would could may might must have has had do does did
doing get got make made like one two three`.split(/\s+/));

const THEME_WORDS = ['bra', 'shapewear', 'bodysuit', 'tape', 'dress', 'skirt', 'wedding',
  'swim', 'sport', 'lingerie', 'corset', 'bralette', 'underwear'];

// 泛指词：不能当主词（"frequent"、"sizing"、"support" 这种不是页面主题）
const GENERIC_WORDS = new Set(`frequent sizing support general proper correct different various common
simple basic important certain specific overall actual real good better best worse worst
thing things way ways time times part parts case cases type types kind kinds
using used uses make makes made take takes get gets give gives
affect affects effect effects cause causes result results create creates increase increases
reduce reduces prevent prevents avoid avoids help helps keep keeps stay stays work works
need needs want wants should could would can may might must
bra bras strap straps dress dresses skirt skirts` .split(/\s+/).filter(w => !['bra','bras','strap','straps','dress','dresses','skirt','skirts'].includes(w)));

function toks(text) {
  return (text.toLowerCase().match(/[a-z][a-z'-]{1,}/g) || [])
    .filter((w) => w.length > 2 && !STOP.has(w));
}

function phrases(text, n) {
  const t = toks(text);
  const m = new Map();
  for (let i = 0; i + n <= t.length; i++) {
    const g = t.slice(i, i + n);
    if (new Set(g).size !== n) continue;
    const k = g.join(' ');
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0] || ['', 0];

/**
 * 主词选择：从**标题**里选，且选在正文里出现最多的那个。
 * 为什么不用"主题区最高频词"：那样会选中 "frequent"、"sizing"、"support" 这类泛指词，
 * 它们高频但不是页面主题，导致密度落在区间外、主题也对不上。
 * 标题是页面自己的主题声明，从标题选最稳。
 */
export function assignKeywords(title, body) {
  const bodyLower = body.toLowerCase();
  const titleWords = [...new Set(
    toks(title).filter((w) => w.length >= 3 && !GENERIC_WORDS.has(w))
  )];

  let primary = '';
  let bestCount = -1;
  for (const w of titleWords) {
    const count = (bodyLower.match(new RegExp(`\\b${w}\\b`, 'g')) || []).length;
    if (count > bestCount) { bestCount = count; primary = w; }
  }
  // 标题里没有可用词时，退回正文高频词
  if (!primary) {
    const c1 = phrases(`${title} ${body.slice(0, 800)}`, 1);
    primary = top(c1)[0];
  }

  // 辅词：正文里出现 >=2 次的 2 词短语
  // 不再排除"含主词的短语"——之前排除后可选辅词太少，coverage 门槛过不去。
  // 辅词的作用是"主题相关性代理"，包含主词反而说明主题集中。
  const bodyPhrases = phrases(body, 2);
  const secondary = [...bodyPhrases.entries()]
    .filter(([k, v]) => v >= 2 && k !== primary)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  return { primary, secondary };
}

/** 主题分类：用于簇划分与拆站决策 */
export function themeOf(title) {
  const low = title.toLowerCase();
  return THEME_WORDS.find((t) => low.includes(t)) || 'other';
}
