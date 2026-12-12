# 蜘蛛池静态站（发现层）

一个**刻意做小**的静态站点：只收录通过质量门的页面，按主题分组，用 sitemap + IndexNow 让爬虫发现它。

它不追求流量，KPI 是**新页面从发布到被抓取的时延**。

---

## 一、这个仓库的结构

```
pool-site/
├─ .github/workflows/deploy.yml   推 main 自动构建并发布到 GitHub Pages
├─ config/pool.json               站点配置（域名、站点名、阈值）
├─ data/
│  ├─ entities.ndjson             去重后的内容实体（335 → 234 可用）
│  ├─ keywords.json               关键词分层（40 标签 / 84 辅词 / 10410 零命中）
│  └─ dedup-report.json           去重报告（21 个重复簇）
├─ src/
│  ├─ build.mjs                   主构建：净化 → 主题过滤 → 质量门 → 渲染
│  ├─ qa.mjs                      质量门（硬门槛 + A 档独家价值要求）
│  ├─ serve.mjs                   本地预览（模拟 /pool 子路径）
│  ├─ indexnow.mjs                只提交 A 级页面
│  └─ lib/
│     ├─ text.mjs                 分词 / SimHash / 关键词密度 / slugify
│     ├─ clean.mjs                去网页噪音 / 结构重建 / 社区帖拼装
│     └─ assign.mjs               从内容反推主词与辅词
└─ package.json                   零依赖，不需要 npm install
```

### 页面结构（只有两层，刻意不做第三层）

```
/                                首页：5 个主题入口 + 最完整的 12 篇
/topics/<topic>/                 主题 hub（≥3 篇才生成）
/topics/<topic>/page/2/          分页（前 3 页 index，其余 noindex）
/<slug>/                         内容页（A/B 级 index，C 级不生成）
/about/                          关于页（信任基础，上线前必须填真实信息）
/404.html  /sitemap.xml  /sitemap-1.xml  /robots.txt  /llms.txt
```

**刻意不做的**（每一项都是抓取配额的黑洞）：

| 不做 | 原因 |
|---|---|
| 站内搜索页 | 无限抓取陷阱 |
| 日期归档 | 纯重复内容 |
| A-Z 索引页 | 只有链接，零独立信息 |
| 标签组合页 | 组合爆炸 |
| C 级页面 | 没有内链指向它，生成了也是孤儿页 |

---

## 二、部署到 GitHub Pages：6 步

### 步骤 1 · 建仓库

在 GitHub 新建 public 仓库，名字随意（示例用 `pool`）。
**名字决定 URL**：`https://<你的用户名>.github.io/pool/`

> 如果你想让站点在根路径 `https://<用户名>.github.io/`，仓库名必须叫 `<用户名>.github.io`。
> 一个账号只能有一个用户站，所以建议先用项目站（`/pool`），以后要迁到自有域名也方便。

### 步骤 2 · 上传文件

在 `pool-site` 目录里执行：

```powershell
cd "H:\独立站工具\蜘蛛池\pool-site"
git init
git add .
git commit -m "init: pool site"
git branch -M main
git remote add origin https://github.com/<你的用户名>/pool.git
git push -u origin main
```

### 步骤 3 · 开启 Pages

仓库 → **Settings** → **Pages** → **Build and deployment**
- Source 选 **GitHub Actions**（不是 "Deploy from a branch"）

### 步骤 4 · 等第一次部署

**Actions** 标签页会看到 `Build and deploy pool site` 在跑。
约 30 秒完成（零依赖，无需 npm install）。

产物地址：`https://<用户名>.github.io/pool/`

### 步骤 5 · 改配置（重要）

`config/pool.json` 里有两处必须改：

```json
{
  "site": {
    "name": "Your Site Name",
    "description": "One sentence about what this site covers.",
    "baseUrl": "https://<你的用户名>.github.io/pool",
    "basePath": "/pool",
    "indexNowKey": ""
  }
}
```

**IndexNow key 怎么生成**：

```
任意 8–128 位 [a-z0-9-] 字符串，推荐 UUID 去掉横线
例：b7f3c2d1e4a5968fb7f3c2d1e4a5968f
```

填进 `indexNowKey` 后重建，`dist/<key>.txt` 会自动生成，部署后可通过
`https://<用户名>.github.io/pool/<key>.txt` 访问——IndexNow 靠这个文件验证归属。

> 注意：`deploy.yml` 里已经用 `POOL_BASE_URL` / `POOL_BASE_PATH` 环境变量自动注入
> 正确的仓库地址，所以 **baseUrl 改不改都不影响部署**，它的作用是本地构建时用对的绝对 URL。
> 如果绑定自有域名，把 `baseUrl` 改成域名，并在仓库 Settings → Pages → Custom domain 里填同一个域。

### 步骤 6 · 上线前必改的三处内容

1. **`/about/` 页面**：`src/build.mjs` 里搜 `Contact`，把占位邮箱换成真实、有人看的邮箱。
   一个没有真实联系方式的站，在信任评估上是减分项。
2. **站点名与描述**：`config/pool.json` 的 `site.name` / `site.description`。
3. **`data/entities.ndjson` 的内容来源**：当前 234 条里有竞品原文（Zivame、Reddit 讨论）。
   上线前必须改写，否则与原文同簇，引擎会选原站。

---

## 三、本地预览

```powershell
cd "H:\独立站工具\蜘蛛池\pool-site"
node src/build.mjs          # 生成 dist/
node src/serve.mjs          # 打开 http://127.0.0.1:8080/pool/
```

`serve.mjs` 会模拟 `/pool` 子路径，和 GitHub Pages 项目站的行为一致——
本地链接能点通，线上就能点通。

---

## 四、构建产出的关键数字（当前数据）

```
输入 335 条实体
  ├─ 丢弃空/过短        13
  ├─ 主题不符（跑题）   88   ← 收纳规则、Gen Z 用语、身材偏好等采集噪音
  └─ 可用              234

质量门分级：A=18  B=39  C=177
  ├─ 进 sitemap         57
  ├─ IndexNow 候选      18（只提交 A 级）
  └─ 不生成（C 级）     177

主题 hub：5 个
  Dresses & skirts=22  Bra fit & style=21  Shapewear & underwear=5
  Care & sizing=5      What to wear under=4
```

**为什么只有 57 个页面还要做站**：池子的作用是"被发现"，不是"堆量"。
一个 57 页、主题聚焦、持续更新的站，抓取效率远高于 500 个模板页。

---

## 五、部署后的验证清单（按顺序做）

| # | 验证项 | 怎么验 | 通过标准 |
|---|---|---|---|
| 1 | 站点能访问 | 打开 `https://<用户名>.github.io/pool/` | 200，样式正常 |
| 2 | sitemap 能访问 | 打开 `/pool/sitemap.xml` | 返回 XML，指向 `sitemap-1.xml` |
| 3 | robots 能访问 | 打开 `/pool/robots.txt` | 含 `Sitemap:` 行 |
| 4 | IndexNow 密钥 | 打开 `/pool/<key>.txt` | 只显示 key 本身 |
| 5 | **提交 sitemap** | [Google Search Console](https://search.google.com/search-console) 添加资源 → 提交 sitemap | 状态"成功" |
| 6 | **提交到 Bing** | [Bing Webmaster Tools](https://www.bing.com/webmasters) 添加站点 | 抓到 sitemap |
| 7 | 跑 IndexNow | 本地 `node src/indexnow.mjs` | 返回 200/202 |
| 8 | 观察抓取 | GSC → 设置 → 抓取统计信息 | 3–7 天内出现抓取请求 |
| 9 | 观察索引 | GSC → 页面 → 已编入索引 | 4 周内 ≥30% |

**第 5 步是整件事的开关**：不提交 sitemap，池子就是个没人知道的静态站。

---

## 六、常见问题

**Q：为什么不把 234 条全上线？**
A：177 条是 C 级（不够 300 词、或事实密度低、或与站内其他页近重复）。
让它们上线会拉低整站质量分类，进而降低抓取配额——**好页面也会爬不动**。
现在它们只留在 `data/entities.ndjson` 里，等你补内容后再跑一次质量门。

**Q：为什么 hub 只有 5 个，不是 40 个标签？**
A：61 个页面分到 26 个标签，每簇只剩 1–5 篇，hub 页会因为链接太少变成薄内容页。
5 个大类每个 4–22 篇，才是有效聚合。标签词仍然在 `keywords.json` 里，留给内容生产用。

**Q：怎么加新内容？**
A：把新的 xls 放进 `pipeline/data/`，跑 `python tools/dedup_corpus.py`，
把新的 `entities.ndjson` 复制到 `pool-site/data/`，push。
`deploy.yml` 每周一会自动重建一次（让 sitemap 的 lastmod 真实变化）。

**Q：GitHub Pages 的 1GB / 100GB 限制会撞吗？**
A：当前 0.66 MB，全站抓一遍约 4 MB。按 45 KB/页算，可以撑到约 22,000 页。
真正先撞的是**抓取配额**，不是体积——见 `docs/15`。

**Q：能不能绑自有域名？**
A：能。在仓库 Settings → Pages → Custom domain 填域名，DNS 加 CNAME 指向 `<用户名>.github.io`，
勾选 Enforce HTTPS。然后把 `config/pool.json` 的 `baseUrl` 改成域名、`basePath` 改成空字符串 `""`。

---

## 七、下一步（按优先级）

1. **改写当前 57 个页面里的竞品原文**（这是上线前唯一的硬门槛）
2. 把 177 个 C 级页补到合格（补事实、补结构、合并近重复）
3. 生产桥接词内容（1813 个 `push up bra for backless dress` 类词，先做 100 个）
4. 4 周后用 GSC 的索引覆盖率决定要不要扩建第二个池子
