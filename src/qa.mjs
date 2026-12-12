// src/qa.mjs —— 质量门（池子版）
// 三层判定：硬门槛（任一不过 -> C）→ A 档要求独家价值 → 软分排序
import {
  stripMarkup, lengthOf, avgSentenceLen, punctuationDensity,
  tokenize, simhash, hamming, simhashHex, keywordDensity,
  secondaryCoverage, factStats, structureStats
} from './lib/text.mjs';

export function scorePage(page, cfg, priorHashes = []) {
  const t = cfg.thresholds;
  const kind = page.kind || 'article';
  const isCommunity = kind === 'community';
  const comments = page.meta?.comments ?? 0;

  const body = stripMarkup(page.body);
  const len = lengthOf(body);
  const lenRequired = isCommunity
    ? (t.communityMinWords ?? 200)
    : (t.enMinWords ?? 300);
  const lenActual = len.words > len.cjkChars ? len.words : len.cjkChars;

  const sentLen = avgSentenceLen(body);
  const punct = punctuationDensity(body);
  const facts = factStats(body);
  const struct = structureStats(page.body);

  // 事实数：优先用上游记录（文章由 N 条已核验事实生成，这是确定信息），
  // 没有记录时才从文本里数字符数。规则型事实（"不要穿白色"）天然无数字，
  // 纯靠文本统计会把这类文章误判为"没有信息"。
  const upstreamFacts = Number(page.meta?.factCount || 0);
  const factCount = upstreamFacts > 0 ? upstreamFacts : facts.factCount;
  const uniqueness = upstreamFacts > 0
    ? Math.min(3, Math.round(upstreamFacts * 0.75))   // 3 条事实 → 2 分；4 条以上 → 3 分
    : facts.uniqueness;

  // 主题区：标题 + 首段
  // 为什么不再把"所有 H2"算进来：H2 常常是长句，会把主题区撑到 600-800 字符，
  // 主词只出现 1-2 次 → 密度被稀释到 0.1-0.2%，全部低于下限。
  // 搜索引擎判断主题主要看 title + H1 + 首段，这个范围才是"主题声明区"。
  const firstPara = page.body.split(/\n{2,}/)[0] || '';
  const themeZone = `${page.title}\n${firstPara}`;
  const density = keywordDensity(themeZone, page.primary);
  const secCov = secondaryCoverage(body, page.secondary);
  const hash = simhash(tokenize(body));

  // 1) 长度 (10)
  const sLen = 10 * Math.min(1, lenActual / Math.max(1, lenRequired));

  // 2) 可读性 (20)
  let sSent = 0;
  if (sentLen >= t.sentenceLenMin && sentLen <= t.sentenceLenMax) sSent = 12;
  else if (sentLen > 0) {
    const d = sentLen < t.sentenceLenMin ? t.sentenceLenMin - sentLen : sentLen - t.sentenceLenMax;
    sSent = Math.max(0, 12 - d * 1.2);
  }
  const sPunct = punct >= t.punctDensityMin ? 8 : 8 * (punct / t.punctDensityMin);
  const sRead = sSent + sPunct;

  // 3) 信息密度 (20)
  const sInfo = 20 * Math.min(1, factCount / Math.max(1, t.factMinCount));

  // 4) 关键词 (15)
  let sDensity = 0;
  if (density >= t.primaryDensityMin && density <= t.primaryDensityMax) sDensity = 9;
  else if (density > t.primaryDensityMax) sDensity = Math.max(0, 9 - (density - t.primaryDensityMax) * 300);
  else sDensity = 9 * (density / Math.max(1e-9, t.primaryDensityMin));
  const sCover = 6 * Math.min(1, secCov / Math.max(1, t.secondaryMin));

  // 5) 结构 (15)
  const h2Min = isCommunity ? (t.communityH2Min ?? 1) : t.h2Min;
  const paraMin = isCommunity ? (t.communityParaMin ?? 2) : t.paraMin;
  const communityOk = isCommunity
    ? (comments >= (t.communityMinComments ?? 5) || (struct.h2 >= h2Min && struct.paraCount >= paraMin))
    : true;
  let sStruct = 0;
  if (struct.h2 >= h2Min) sStruct += 5; else sStruct += 5 * (struct.h2 / h2Min);
  if (struct.paraCount >= paraMin) sStruct += 4; else sStruct += 4 * (struct.paraCount / paraMin);
  if (struct.hasTable || struct.hasList) sStruct += 3;
  if (struct.faqCount >= (t.faqMin || 0)) sStruct += 3;
  else if (t.faqMin) sStruct += 3 * (struct.faqCount / t.faqMin);
  else sStruct += 0;
  if (isCommunity && comments >= (t.communityMinComments ?? 5)) sStruct = Math.max(sStruct, 12);
  sStruct = Math.min(15, sStruct);

  // 6) 站内重复 (10)
  let maxSim = 0, nearest = null;
  for (const p of priorHashes) {
    const sim = 1 - hamming(hash, p.hash) / 64;
    if (sim > maxSim) { maxSim = sim; nearest = p; }
  }
  let sDup = 10;
  if (nearest) {
    const d = hamming(hash, nearest.hash);
    sDup = d <= t.simhashHamming ? 0 : Math.min(10, ((d - t.simhashHamming) / 8) * 10);
  }

  // 7) 不可替代性 (10)
  const sUniq = 10 * Math.min(1, uniqueness / 3);

  const score = sLen + sRead + sInfo + sDensity + sCover + sStruct + sDup + sUniq;

  // 硬门槛
  const gates = [
    { key: 'length', ok: lenActual >= lenRequired, detail: `${lenActual}/${lenRequired}` },
    { key: 'facts', ok: factCount >= (isCommunity ? (t.communityMinFacts ?? 2) : t.factMinCount), detail: `${factCount}` },
    { key: 'structure', ok: isCommunity ? communityOk : (struct.h2 >= t.h2Min && struct.paraCount >= t.paraMin), detail: `h2=${struct.h2},p=${struct.paraCount}` },
    { key: 'keyword', ok: density >= t.primaryDensityMin && density <= t.primaryDensityMax, detail: `${(density * 100).toFixed(2)}%` },
    { key: 'coverage', ok: secCov >= t.secondaryMin, detail: `${secCov}/${t.secondaryMin}` },
    { key: 'similarity', ok: maxSim < 0.95, detail: maxSim.toFixed(3) },
    { key: 'uniqueness', ok: isCommunity ? true : uniqueness >= (t.uniquenessMin ?? 1), detail: `${uniqueness}/3` }
  ];
  const gateFailed = gates.filter((g) => !g.ok);

  const gradeRaw = score >= t.gradeA ? 'A' : score >= t.gradeB ? 'B' : 'C';
  let grade = gradeRaw;
  let downgradedBy = null;
  if (gateFailed.length) { grade = 'C'; downgradedBy = 'gate'; }
  else if (grade === 'A' && !isCommunity && uniqueness < (t.aRequiresUniqueness ?? 2)) {
    grade = 'B'; downgradedBy = 'uniqueness';
  } else if (grade === 'A' && isCommunity && comments < (t.communityAComments ?? 20)) {
    grade = 'B'; downgradedBy = 'interaction';
  }

  const reasons = [];
  if (lenActual < lenRequired) reasons.push(`length ${lenActual}/${lenRequired}`);
  if (facts.factCount < (isCommunity ? (t.communityMinFacts ?? 2) : t.factMinCount)) reasons.push(`facts ${facts.factCount}`);
  if (!gates[2].ok) reasons.push('structure');
  if (density < t.primaryDensityMin) reasons.push(`primary ${(density * 100).toFixed(2)}%`);
  if (density > t.primaryDensityMax) reasons.push(`stuffing ${(density * 100).toFixed(2)}%`);
  if (secCov < t.secondaryMin) reasons.push(`coverage ${secCov}`);
  if (maxSim >= 0.95) reasons.push(`dup with ${nearest?.slug}`);

  return {
    slug: page.slug, title: page.title, cluster: page.cluster, kind,
    grade, gradeRaw, downgradedBy, score: Number(score.toFixed(1)),
    breakdown: {
      length: Number(sLen.toFixed(1)), readability: Number(sRead.toFixed(1)),
      info: Number(sInfo.toFixed(1)), primary: Number(sDensity.toFixed(1)),
      coverage: Number(sCover.toFixed(1)), structure: Number(sStruct.toFixed(1)),
      duplication: Number(sDup.toFixed(1)), uniqueness: Number(sUniq.toFixed(1))
    },
    metrics: {
      words: len.words, avgSentenceLen: Number(sentLen.toFixed(1)),
      punctDensity: Number((punct * 100).toFixed(2)),
      factCount: factCount, primaryDensityPct: Number((density * 100).toFixed(2)),
      secondaryCovered: secCov, h2: struct.h2, paraCount: struct.paraCount,
      uniqueness: uniqueness, maxSimilarity: Number(maxSim.toFixed(3)),
      simhash: simhashHex(hash)
    },
    reasons,
    gateFailed: gateFailed.map((g) => `${g.key}(${g.detail})`),
    policy: {
      inSitemap: grade !== 'C',
      sitemapPriority: grade === 'A' ? 0.8 : 0.4,
      robots: grade === 'C' ? 'noindex,follow' : 'index,follow',
      submitIndexNow: grade === 'A'
    }
  };
}

export function runQA(pages, cfg) {
  const results = [], prior = [];
  const ordered = [...pages].sort((a, b) => String(a.cluster).localeCompare(String(b.cluster)));
  for (const p of ordered) {
    const r = scorePage(p, cfg, prior);
    results.push(r);
    prior.push({ slug: p.slug, hash: simhash(tokenize(stripMarkup(p.body))) });
  }
  const byGrade = { A: 0, B: 0, C: 0 };
  for (const r of results) byGrade[r.grade]++;
  const nearDup = results.filter((r) => r.metrics.maxSimilarity >= 0.95).length;
  const dupRate = results.length ? nearDup / results.length : 0;
  return {
    site: {
      total: results.length, byGrade, nearDuplicatePages: nearDup,
      nearDuplicateRate: Number(dupRate.toFixed(3)),
      sitePassesDupCheck: dupRate <= cfg.thresholds.dupRateMax,
      indexable: results.filter((r) => r.policy.inSitemap).length,
      indexNow: results.filter((r) => r.policy.submitIndexNow).length,
      avgScore: Number((results.reduce((a, r) => a + r.score, 0) / Math.max(1, results.length)).toFixed(1))
    },
    pages: results
  };
}
