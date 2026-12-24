# ROADMAP

## 当前状态

2026-12-24 09:30，日报编辑修复 `4cdbb72` 已上线。[补刊](https://github.com/Freza00/us-housing-daily/actions/runs/51481469815) 使用备用通道按北京时间 05:00 原截稿点另建 r2，保留原失败版及额度账本。[刊物 5c4f369](https://github.com/Freza00/us-housing-daily/commit/5c4f369) 满额 20 张，独立终审核验及四路生产校验通过。首条保留 12 月 22 日 MND 归档热备报价，覆盖状态 `degraded`（`market_data_gap`），85 源中 72 成功；此次人工迟到补刊不计为自动准时。

2026-12-23 10:13，日报主修复 `aaf9e4b` 已上线。[周三补发](https://github.com/Freza00/us-housing-daily/actions/runs/51224336544) 沿用北京时间 05:00 截稿点，使用备用通道另建修订，保留原失败额度记录。[刊物 a08292d](https://github.com/Freza00/us-housing-daily/commit/a08292d) 共 20 张，线上四路一致。此次补发晚于 09:00，自动首跑稳定性和后续生产采集仍需观察。[实施与验收](docs/archive/2026-12-23-daily-reliability.md)。

2026-12-18 16:56，按事件合稿代码 `7aaee3e` 已上线。12 月 18 日重跑日报由 [GitHub Actions 50258565030](https://github.com/Freza00/us-housing-daily/actions/runs/50258565030) 发布为 `f725424`，共 20 张卡、13 条硬数据读数、82 条排期。生产信源覆盖仍为 `degraded`，原因为 `market_data_gap` 和 `snapshot_gap`。自动终审回退并保留成稿，随后独立 xhigh 完整审读通过，原刊可保留。自动终审的提示与局修诊断已在本地修正，真实模型表现待验证。生产信源覆盖仍待连续两期核验。ChatGPT Dot 尚未创建任务。[方案及验收](docs/archive/2026-12-18-daily-events.md) · [上期复盘与补采来源](docs/validation/2026-12-16-operations.md) · [交付规则与生产验收](docs/delivery-calendar.md)。

2026-11-30 15:43，已完成生产重跑 `2026-11-30` 日报 `r2`（回退 32 源水位提交 `647d4f8` -> Actions run [`46372137711`](https://github.com/Freza00/us-housing-daily/actions/runs/46372137711) -> 数据提交 `d96c194`，修订 `46372137711002`，`daily-pool-v2` 满额 20 条、`selection_shortfall: 0`、10 个 WordPress 翻页源 0 分页报错、`mnd-rates` 首条锁定、精准稀缺溢出 1 条、黑五假期提示命中、`reviewer` 6 处局修通过、`check-publication.mjs daily` 返回 `online_verified`）；并针对重跑中发现的 3 个旧水位源带入超 7 天历史漏网稿问题，本地完成**日报补采 7 天硬上限与重要性优先排序**改动（`DAILY_BACKLOG_MAX_AGE_MS = 7 天` 贯通 `sourceLower`／`stageCapture`／`dailyPublicationEligibility` 排除 `backlog_expired` 并解除老旧水位源 `page_cap_exhausted` 死锁；`prepareCandidates`、`editorInstructions` 与 `selectItems` 统一优先当期在窗新稿并按重要性优先补采 7 天内高价值漏网稿，不影响 10 天房贷利率归档热备或周／月报周期），本地 `npm test` 469/469 通过、216 份归档零差异，已提交推送上线（新规则自下一工作日 2026-12-01 定时出刊生效）。

2026-11-30 15:02，已将 2026-11-30（感恩节黑五后周一）与 2026-11-27（感恩节次日）全链路根因修复及契约加固正式上线（代码提交 `5a9c245`，合并远端 11 月 26--30 日已刊数据提交 `83972f5`，`Validate Pipeline` CI run [`46370292780`](https://github.com/Freza00/us-housing-daily/actions/runs/46370292780) Node 22 `468 / 468` 与 216 份归档 `diffs: []` 通过，Vercel Production `8159187612` `success`，线上 `https://news-agent-mu.vercel.app/` 9 路资源与数据 SHA-256 逐字节一致、`check-publication.mjs daily` 返回 `online_verified`）：确认周一 72 小时窗口覆盖美东 11 月 26 日 16:00 至 11 月 29 日 16:00（含周五、周六与周日截至 16:00 ET，跨黑五正午）；已实施 ① RSS 水位翻页（10 个 WordPress 源配置 `rss_max_pages: 3`）使用顺序结构化 XML 解析器（`detectXmlFeedType`/`parseFeedDetailed`，跳过 XML 注释、将 `<![CDATA[...]]>` 视为不透明文本、按精确父级深度忽略 Atom/RSS 扩展元素内嵌套条目、执行有限结构化良构检查并输出 `well_formed`），后页重定向至聚合源（`news.google.com`，含 HTTP 200 与 HTTP 304 保留实际 `res.url`）或返回空分页时均如实记录 `pages_fetched` 与 `raw_entries`、拒绝签发覆盖并冻结 `source_upper`，缺 `raw_entries` 或 `well_formed !== true` 旧缓存禁 304 复用；HTTP 202 先检明确 AWS WAF 头并结构化区分 `waf_challenge` 与 `http_202`；HTML 目录探活证据检查在 `prefer_link_title` 裁剪生成最终 `built` 后执行，连续 `>= 3` 篇受阻熔断以可读正文成功数为 0 判定；② 首条房贷利率承诺加固至 `daily-pool-v2` 契约，`isQualifiedLeadRateStory` 与 `assertDailyLeadRate` 默认要求满足 `hasPublicationEvidence` 的有效正文句，`isObservedUsRateSentence` 拦截句级预测／条件／认识论否定、分句级动词否定与关系从句借位（`RATE_MOD_SRC` 收紧为闭集领域修饰语、`RATE_PRED_SRC` 支持 `remained/stayed/held steady` 并排除裸 `lower/higher` 与连字符复合词），覆盖真实 MND 冻结样本 `703089089466dfad` 的 `set their initial rates higher` 措辞；归档热备逐条校验字段类型并在补文前后按独立合格基准源数补入近 10 天归档热备；`daily-pool-v1` 在 `validateIssue` 统一传 `strictUsScope: false` 保留原旧国家校验并独立保留 `isLegacyMortgageRateStory`，维持旧契约判定双向零漂移；③ `selectItems` 仅实际溢出时设 `spillover_allowed: true`，`assembleDailyEdition` 遍历四档位全部候选择优封版；④ 软化新旧假期横幅文案（`app.js?v=2026-11-30-resilience-3`）；⑤ `verify-archives.mjs` 与 `.github/workflows/validate.yml` 覆盖 `data/**`、PR merge-base、`push` 不可达 `before` 失败封闭及手动 `base_ref`。本期 11 月 30 日原 12 条归档保持不动，新规则从下一工作日定时出刊生效，生产 Actions runner 实况待上线后连续观察至少 2 期。

2026-11-25 12:05，本地完成来源入口与逐源漏斗治理、三刊证据准入、信源巡检和双语页面告警。9 个目标源通过本机严格取文与日期抽样，受限源与仅发现源按实际状态展示。生产 Actions runner 取文与首次出刊留待上线后核验。[定向信源实测](docs/source-coverage.md)。

2026-11-23 16:28，方案 C 已在周报补发基点 `fcd633a0944465f8eec2375095ac429c359323ef` 完成本地实施、首轮终审修复与验收。模型阶段在同一 Actions job 内继承备用路由，同版总预算 900,000 ms，job 第 21 分钟停止模型请求、上限 25 分钟。终审按四态保留结果，使用 24,000 completion tokens 与 210／270 秒首字节／总时限。周报自动 `r2` 通过 gate、恢复 CLI 和流水线的本地闭环，月报通过恢复附件与窗口边界测试。本地全量测试 435 项通过，变更尚未上线。

协调者提供的 `2026-11-16` 周报补发记录（run `45132667872`）显示，旧终审配置两次在约 148 秒收到首字节，并在 10,000 completion tokens 上限处截断。本轮已提高限额，后续真实刊物的终审耗时与完成率仍待上线验证。

2026-11-18 16:52，已将默认模型切换 `gpt-6.2-sol`（`editor`／`writer` `high` + 写后 `reviewer` `xhigh`）、日报第 1 条固定为最新美国房贷利率、速读摘要末尾 30 天重要发布与报告前瞻（`executive_summary.outlook`）及 `opus5.5-high` 12 步行动方案（`R1`--`R9`）与 `sol6.2-medium` 审计补强正式上线（代码提交 `eb01c8f`，CI `440 / 440` 通过，Vercel Production `7878222128` `success`，GitHub Actions `LLM_MODEL` Secret 已同步为 `gpt-6.2-sol`），并通过生产运行 [`44268419380`](https://github.com/Freza00/us-housing-daily/actions/runs/44268419380) 刷新发布 `2026-11-18` 日报（数据提交 `b7f30e9`，`revision: 44268419380002`，`20` 条，`complete`）：第 1 条（`items[0]`，`national` 首条）固定为最新美国 30 年期按揭利率（`7.58%`），速读摘要末尾完整展示中英双语 30 天官方发布与报告前瞻；生产实况同时验证了 `writer` 主通道超时后自动粘性切换 `backup` 单卡局修成稿、`R2` 满额成稿进入 `reviewer` 及 `reviewer` 触及 `660s` 总预算上限时的非破坏性回退保底，`https://news-agent-mu.vercel.app/` 6 路核心资源与数据 SHA-256 逐字节匹配。[上线验收](docs/validation/2026-11-18-sol62-rate-outlook-release.md)。

2026-11-18 16:05，已按 `opus5.5-high`（`claude-opus-5-5-high`）制定的 12 步行动方案完成 `R1`--`R9` 全部残留盲点闭环，并经 `sol6.2-medium`（`gpt-6.2-sol`，`reasoning_effort: "medium"`）二次复核强化 `R5` 元数据防回退护栏：
1. **利率置顶与准备期闭环（`R1`、`R6`、`R7`、`R8`）**：在 `scripts/lib/editorial.mjs` 抽出单一事实源 `isBenchmarkRateStory(item)` 统一 3 处利率识别；`pickFallbackRate` 增加 `10` 天时效封顶（`RATE_FALLBACK_MAX_AGE_MS`）且仅对基准利率稿开放 `collector.enrich` 后的补救通道，使用 `insufficientIds` 集合拦截普通稿因 `insufficient_evidence` 被拒后绕过二次门槛回流，同步清理孤儿 `fallbackRateId` 并修正 `candidatePreparation.rejected` 统计；`pipeline.mjs` 选稿后救回逻辑改为遍历全部候选逐个校验 `validateDecisions` 与 `isDailyUSStory`，并写入 `_diagnostics.rate_pin`（`{ id, method, failures }`）。
2. **单进程/跨进程一致性与终审容错闭环（`R2`、`R3`、`R4`、`R5`、`R9`）**：统一单进程与冷恢复的 `writerExhausted = !!partialEdition` 判定，避免单进程 `writer` 局部修复耗尽 `3/3` 时跳过 `reviewer` 阶段；冷恢复 `savedReview` 时完整透传 `fallback_reason`；在 `scripts/lib/release-calendar.mjs` 新增 `outlookAllowedDates`（`[-5, +35]` 天容差）与 `outlookDateMentions`，在生成期（`strictOutlookDates: true`）拦截 `outlook` 越界幻觉日期并在 `prepareReview` 局部回退至 `writer` 原 `outlook`（不改动 `validateIssue` 历史归档契约，`41` 份归档 `100%` 兼容）；在 `persistParts` 与 `assembleDailyEdition` 记录 `outlook_fallback` 诊断；抽出 `buildReviewDraft` 使 `createReviewRepair` 仅携带被拒局部条目与 `all_item_ids`，同时在校验层拦截未展示条目及未授权元数据修改。`npm test` `440 / 440` 全部通过（0 失败 / 0 跳过）。

2026-11-18 14:45，已完成日报两项新规范的文档修订、全链路实现、十维红队/第一性原理复盘，并经 `gemini-4-carbon-high`（`carbon-high`）与 `claude-opus-5-5-high`（`opus5.5-high`）双模型独立交叉审计修补全部 7 处 P0/P1 跨模块与冷恢复边界漏洞：
1. **日报第 1 条固定为最新房贷利率**：新增按揭利率日更专用源 `mnd-rates`（`Mortgage News Daily — Rate Watch`，`https://www.mortgagenewsdaily.com/rss/rates`，权重 `10`，`rate_benchmark: true`）并与 `freddie-pmms` 协同作为基准源；在 `news-core.mjs`、`sources.mjs` 与 `pipeline.mjs` 全链路透传 `rate_benchmark: true`，将 `fallbackRateId` 提升至函数顶层作用域并持久化进 `snapshot.fallback_rate_id`（防止 `ReferenceError` 及跨阶段恢复丢失），在 `collector.enrich` 后补充利率候选兜底（消除 `80` vs `160` 字符门槛断层），并在 `editor` 误判 `keep: false` 或跨栏错分（非 `national`）时以 `bindEditorialEvidence` 零额外请求自愈归一至 `national`；`assembleDailyEdition` 在预算内严格保护 `primary[0]`（同时修复 `deferred` 非首条 `importance >= 4` 下标判定，并在 3 次 `writer` 预算耗尽 `allowPartial: true` 时允许安全降级保留其余 19 张合格卡）。
2. **日报速读摘要末尾新增未来 30 天重要发布与报告前瞻 + `reviewer` 阶段容错加固**：`scripts/lib/release-calendar.mjs` 提供含美国联邦法定节假日顺延（元旦、六月节、退伍军人节、感恩节、圣诞节）、FOMC 双日议息窗口及常用统计基数（`20-City`、`10-Year`、`2-day`、`1..12` 等）的确定性 30 天官方发布日历；修复 `persistParts` 在 `outlook` 报错时自动以 `buildDefaultOutlook` 落盘保底 `savedMetadata`（避免连坐丢弃合格 `sentences`），修复 `prepareReview` 仅修订 `sentences` 时保留原 `outlook`，修复周/月报 `shortDraft` 传入短编号 `id` 生成 `evidence_id`（消除 16 位哈希 ID 泄漏），修复 `createReviewRepair` 透传 `error.message` 及 `preassembled` 跨进程识别已耗尽 `writer` 账本，并在 `reviewer`（`sol6.2-xh`）耗尽重试或超时/报错时自动回退保留已通过确定性校验的 `writer` 成果。`npm test` `429 / 429` 全部通过（0 失败 / 0 跳过）。

2026-11-18 11:07，已完成本地默认模型切换至 `sol6.2-high`（`gpt-6.2-sol`，`reasoning_effort: "high"`）与写稿后新增独立 `reviewer` 审核阶段（`sol6.2-xh`，`gpt-6.2-sol`，`reasoning_effort: "xhigh"`），并在主用通道（`LLM_ENDPOINT` + `LLM_API_KEY`）与备用通道（`LLM_BACKUP_ENDPOINT` + `LLM_BACKUP_API_KEY`）同步启用：单一 `createLlmClient` 实例支持按阶段传入 `model`／`effort`，使 `editor`（`high`）、`writer`（`high`）与 `reviewer`（`xhigh`）共享主备自动粘性切换与双密钥完整脱敏；`reviewer` 阶段在 `writer` 落盘后对全部出刊卡片、双语速读与主线执行事实、数字、机构资产 `impact` 与排版复核，仅在必要时返回局部修订并再次通过全量确定性校验（`prepareWritingCard`／`prepareWritingMetadata`／`validateWriting`），写入 `reviewer.json` 与 `ready.json`。`npm test` `425 / 425` 全部通过（0 失败 / 0 跳过）；`node --env-file=.env scripts/probe-model.mjs` 实测验证 `gpt-6.2-sol` 在 `high` 与 `xhigh` 下遇主通道 `ne.aineapi.com` 返回 `HTTP 503 model_not_found` 时自动粘性切换至备用官方端点 `api.openai.com` 并 `HTTP 200` 通过。本地未执行 `git commit`／`git push` 或线上部署，生产环境待授权提交与推送后生效。

2026-11-17 20:21，已按 `opus5.5-high` 方案上线覆盖降级分层与周／月报受限 `r2` 自动快照补全修订（`3860ee5`，CI run `44081597651` `423 / 423`、`Node.js v22.23.4`，Vercel `success`）：收紧 `daily` 的 `degraded` 触发边界（仅 `snapshot_gap`、`required_source` 或 0 入选栏目的 `section_lead_gap` 标为 `degraded`，已有入选稿栏目的漏斗缺口与非必需 `403` 来源留在 `_diagnostics` 与“来源与行业覆盖”明细）并记录 `coverage_reasons`；删除前端 `public/app.js` 失实的“补齐后可更新”提示并改为按原因／版本／历史兼容的真实说明；在 `calendar.mjs` 新增受 `withinRecoveryWindow`／`recoverableRevision` 严格封顶的周（截稿后 48h 内工作日）／月（次月前 3 个工作日）单次 `r2` 自动修订机制，配齐 `weekly.yml`/`monthly.yml`/`vercel.json`/`dispatch.mjs` 补偿调度，全链路共用于 `can-run.mjs`、`restore-issue.mjs`、`pipeline.mjs`、`publish.mjs` 与 `publication.mjs`。线上 `https://news-agent-mu.vercel.app/app.js` 散列与提交一致，Playwright 桌面/移动端 ZH/EN 日/周/月报实测 0 失实提示、0 报错、0 溢出。[上线验收](docs/validation/2026-11-17-coverage-tiering-release.md)。

2026-11-17 16:52，日报速读防丢弃修复已上线（`bedc6de`，CI `419 / 419`、Vercel `success`），并已完成 `2026-11-16` 冻结原料补刊与 `11-17` 快照边界对齐（`59f79bb`，`20` 条、`summary_status: available`）及 `daily.yml -f force=true -f use_backup=true` 刷新 `2026-11-17`（run `44048928283` / `0094946`，`19` 条、含 `18` 条 `11-16` 新闻、与 `16` 号 `0` 重叠、完整双语速读）；`node scripts/check-publication.mjs daily` 返回 `online_verified`，线上 `12` 路 SHA-256 与 Playwright 桌面/移动端双语核验全部通过。真实定时调度主通道阻塞自动切换、月报自动首跑及连续 SLA 仍待观察。[上线验收](docs/validation/2026-11-17-daily-summary-and-backfill-release.md)。

2026-11-17 13:40，主备 LLM 故障自动粘性切换与三类工作流单次手动开关（`use_backup=true`）已以 `bcf5cf4` 同步上线，Vercel 部署 `success`（`4FymeLKPXzMF2gWg5LBaxJV6b8xT`）；2026-11-09 周报已通过 `weekly.yml -f force=true -f use_backup=true` 走 OpenAI 备用端点一次通过（run `44007345875` / `630cbdf`，20 条、3 条主线），CI `408 / 408`、线上 11 路 SHA-256 及 Playwright 桌面/移动端双语渲染全部通过。[备用验收](docs/validation/2026-11-17-backup-failover-release.md)。

2026-11-12 16:20，编辑证据与覆盖机制以 683091f 同步开源并上线，Vercel success；主工作区、发布副本及 Node.js 22 CI 各 381 项通过，17 路生产资源和 39 个语言状态通过。新协议冻结前集中修字段，按主事件派生资本属性，区分选稿／写稿及正文／日期缺口。今天原 16 条、周月报和原状态保持；13 号新协议真实首跑待观察。[生产验收](docs/validation/2026-11-12-editorial-mechanism-release.md)。

2026-11-11 10:25，11 号人工 r2 的 20 条及通用改造已同步开源并上线。数据 9555175、代码 fbfaae3，Vercel success；发布副本及 Node.js 22 CI 各 340 项通过，生产 16 路内容和 39 语言状态通过。主备稿封版、美国范围、固定证据窗口、稀缺板块补文机会及冻结的近期事件台账生效。剔除英国／重复事件后 BTR 本期为 0，BTR List 原站 403 仍待解决。人工补刊保留原 1／3 账本，不记为自动准时。[生产验收](docs/validation/2026-11-11-workflow-release.md)。


11 月 10 日日报 17 条、11 月 2—9 日周报 20 条及通用修复均已同步开源并上线。数据提交 263864f／b5769c2，代码 6641efa，Vercel success；发布副本与 Node.js 22 CI 各 332 项通过，生产 15 路散列、39 语言状态核验通过。发布前纳入 11:37 迟到补偿的最新 editor 2／writer 3 账本，保留 16 好卡，只补齐失败卡。人工迟到恢复不记为自动稳定，未改调度或启用外部通知。[生产验收](docs/validation/2026-11-10-reliability-release.md)。

11 月 9 日 r1 已以 eac3fe8 发布，通用修复 f0201f1 已上线。2026-11-09 11:39，sol6.1-high 完成 `impact` 规则、20 张卡片及发布／恢复链路复审：收紧为机构资产视角、依证据判断方向与期限，删除指标到标签的机械映射；仅第 6 条（`5256d67a543953a1`）由 `short-neg` 修正为 `neutral`，归档、latest 与首页 payload 一致，r1 冻结版保持。主工作区及 origin/main 隔离副本各 325／325 已通过，已以 395091f 完成六文件提交及生产发布；CI、Vercel 和四路线上核验成功，结果见 `.tmp/daily-20261109-fix/impact-review-and-release.json`。本次无模型或源站采集请求。[此前验收](docs/validation/2026-11-09-daily-recovery-and-budget-fix.md)。

全页修复已以 5a00784 同步开源 main 并上线，Vercel success；发布副本和 Node.js 22 CI 各 298 项通过，线上 13 路资源／数据匹配。实际生产页面 15 场景／39 语言状态及 15 边界检查通过，0 页面异常／横向溢出。6 号仍为原 20 条，CFPB 原栏目保留；新分类提示仅影响未来生成。[生产验收](docs/validation/2026-11-06-page-fix-release.md)。

5 号首跑已验证候选增补生效：05:36:52 自动启动、05:41:10 完成 20 条线上四路核验；51 条初始候选、检查 72、复验后送审 57，editor 1 次／writer 2 次。后续补偿没有再次生成。英文摘要／主线泄漏和分类缺口已复现并完成本地修复，通用修复已上线，5 号仍为原稿。[运行与产品复核](docs/validation/2026-11-05-run-language-classification-review.md)。

11 月 4 日测试时钟修复及 16 条日报已同步开源并上线。修复提交 4514369，主工作区、隔离副本及 Node.js 22 CI 各 249 项通过，规则散列不变；补跑 41842020832 完成生成并由 c7ba641 推送，editor／writer 各 1 次。该任务因线上交付超时仍记 failure；随后 f98420b 单独恢复部署，Vercel success、四路线上数据与原候选完全一致，恢复未新增模型请求。自动数据提交缺少部署记录的原因仍待查，不记为准时或全程自动成功。[验收](docs/validation/2026-11-04-test-clock-implementation.md)。

11 月 3 日 17 条日报和通用修复均已同步开源 main 并上线。先以 413682d 发布旧规则恢复稿，再以 cc48955 修复数字区间／负号解析、最终排版校验和冻结卡片／摘要恢复；Node.js 22 CI 的 242 项通过，Vercel success。两次部署后的首页、latest、归档及索引均匹配候选。零新模型／源站请求，原规则、r1、账本及原工作区业务数据保持；下次自动首跑和连续准时出刊仍待观察。[发布验收](docs/validation/2026-11-03-daily-range-release.md)。

11 月 2 日完整美东周／月周期、下午错峰及固定原文日期已提交 d160c43、同步开源 main 并上线。Node.js 22 CI 的 237 项通过，Vercel success；线上新版 HTML／JS／CSS、周／月中英文固定日期与真实窗口均核验通过，七个已刊数据路由散列不变。本期周报保留原截止点和稿件，不重做新修订；北京 11 月 2 日 05:00 至 13:00 的 8 小时仅为本次周报切换未补发的过渡窗口，日报和月报仍各按自身规则收录。新周报从 11 月 9 日观察，月报下次为 12 月 1 日；未注册额外观察器或通知。[生产验收](docs/validation/2026-11-02-periodical-calendar-production.md)。

11 月 2 日周报、10 月月报均已恢复并上线，各 20 条；latest、当期归档和日期列表逐项与冻结候选一致。摘要／月份修复及来源状态去重／100 MiB 文件门禁已同步开源 main，代码合入提交 23cc0fd；Node.js 22 CI 的 225 项通过，Vercel success。实际月报输入从 188.7 MB 降到 1.0 MB，全部不同来源观测、覆盖缺口、payload／冻结附件／账本保持。本轮新增模型及源站采集请求均为 0；原工作区正式数据保持，11 月 2 日线上日报及首页资源未改变。[发布验收](docs/validation/2026-11-02-periodicals-release.md)。

11 月 2 日日报首跑失败后，同版冻结阶段与 18 张合格卡片被自动恢复，08:51:43 完成 20 条线上核验，形成首个强化后的真实恢复样本；来源 66／77 成功，HAR 超时，本期 degraded。周报此前三次摘要超长、writer 额度用尽，现已用完整句候选恢复；月报此前生成成功但输入文件过大导致推送受阻，现已修复并恢复交付。两者属于人工恢复发布，不能记为准时自动出刊。[原日志与双顾问对照](docs/validation/2026-11-02-advisor-comparison.md)。

默认模型切换为 `gpt-6.2-sol`（`editor`／`writer` 均为 `high`，`reviewer` 为 `xhigh`），主备双通道均已接入自动粘性切换。北京时间工作日日报 05:00 首跑、09:00 可读目标；周报周一 14:00 首跑、15:00 目标；月报次月首个周一至周五 15:00 首跑、16:00 目标，不另排除法定节假日。周报与月报采用完整美东自然周期，同日错峰且互不依赖对方成功；调度和外部服务仍可能使发布延后。新配置已部署接受，下一次真实 cron 执行、连续 SLA 及实际 redeploy 尚待后续验证。

P0 自动出刊强化已完成代码与本地验证：冻结版本、分阶段附件、卡片／摘要局部恢复、跨运行额度账本、独立候选发布及线上确认均已实现；隔离版和主工作区各 205 项测试通过。Astra max 最终只读复审通过，独立 79 项测试通过。已按用户授权提交 69a45a1、同步开源 main 并上线 Vercel，Node.js 22 CI 的 205 项通过，生产内容核验通过。独立外部截止调度与通知继续不启用。[生产证据](docs/validation/2026-10-30-automation-hardening-production.md)。[本地验收](docs/validation/2026-10-30-automation-hardening-implementation.md)；[施工清单](docs/plans/2026-10-30-automation-hardening-implementation.md)。

## 进行中

- 2026-11-18 16:52 默认模型 `gpt-6.2-sol`（`high` + `xhigh` `reviewer`）、日报首条房贷利率置顶与速读摘要 30 天发布前瞻已以 `eb01c8f` 上线，并以 `b7f30e9`（run `44268419380`）完成 `2026-11-18` 生产刷新与线上核验；后续工作日定时首跑下主通道稳定性及跨进程 `reviewer` 在充足剩余时间预算下的实况表现持续观察。[上线验收](docs/validation/2026-11-18-sol62-rate-outlook-release.md)。

## 待确认

- `outlook` 已通过 `outlookAllowedDates`（`[-5, +35]` 天窗口）拦截越界幻觉日期，但单句内将合法报告名与另一合法日程日期错配的残余风险（回退保底为 `buildDefaultOutlook`），待观察生产实况表现后再决定是否引入实体-日期配对级校验。

- 2026-11-17 20:21 实施并上线 `opus5.5-high` 方案（`3860ee5`）：收紧 `daily` `degraded` 触发边界并输出 `coverage_reasons`；删除 `public/app.js` 失实的“补齐后可更新”提示并区分新刊原因、周／月 `r2` 与历史兼容归档；新增 `withinRecoveryWindow`／`canAttemptRecoverySchedule`／`recoverableRevision` 与 `loadWindowSnapshots` 并在 `can-run.mjs`、`restore-issue.mjs`、`pipeline.mjs`、`publish.mjs`、`publication.mjs` 与 `dispatch.mjs` 统一执行周 48h／月前 3 工作日、仅 `r1 -> r2` 快照清零后的受限自动补全修订；扩充 `weekly.yml`/`monthly.yml`/`vercel.json` 补偿调度与 `coverage-tiering.test.mjs`。后续真实周／月 `r1 -> r2` 线上定时触发待观察。[上线验收](docs/validation/2026-11-17-coverage-tiering-release.md)。

- 2026-11-17 16:52 日报速读主选约束与预算内局修（`bedc6de`）、主备手动/自动切换（`bcf5cf4`）已上线，`2026-11-16` 经冻结原料手动补刊（`59f79bb`）、`2026-11-17` 经 `use_backup=true` 刷新（`0094946`）、`2026-11-09` 周报经 `use_backup=true` 恢复（`630cbdf`）；真实定时任务遇主通道阻塞自动切换备用的生产触发、月报自动首跑及连续 SLA 仍待后续观察（手动补刊与 `use_backup=true` 恢复均不计为全自动准时成功）。[上线验收](docs/validation/2026-11-17-daily-summary-and-backfill-release.md)。

- 6 号补发与通用地域校验修复已提交、同步开源并上线；后续自动出刊和上游流稳定性待观察。未增加模型额度或通知，人工恢复不计为自动准时成功。[生产记录](docs/validation/2026-11-06-geography-release.md)。

- 11 月 4 日 P0 修复和 16 条补发均已完成，自动数据提交未建部署记录的具体原因待查；本次人工恢复交付不能证明后续自动交付稳定。P1 工作流职责划分继续不实施。[验收](docs/validation/2026-11-04-test-clock-implementation.md)。

- 11 月 9 日周报首跑失败后已按旧规则人工恢复交付；新生成规则后续周报首跑与 12 月 1 日月报仍待观察。周报旧 8 小时过渡窗口不补发、不自动移入下一自然周。[施工与边界](docs/plans/2026-11-02-periodical-calendar-trial.md)。

- 日报真实 runner 阶段上传／恢复、同版续写与线上交付已验证一次；周／月报人工恢复发布和生产交付也已验证。实际 redeploy、连续 10 工作日 SLA 及周月报修复后的自动首跑仍待观察。外部观察器调度和通知继续不启用；12 号自动交付 16 条，编辑证据与覆盖机制的新修复已上线，后续真实首跑与连续稳定性仍待观察。
- 30 号生产原料证实 INVH 公告正文取得成功，因已在 29 号发布而按 seen 去重；AMH 本期源检查正常但无当期新稿，新的正文补抓仍待观察。本机与 runner 验证证据分别记录。[本轮证据](docs/validation/2026-10-30-publication-eligibility.md)。
- 30 号真实两阶段生成及诊断 artifact 已验证能运行，定时阶段数字校验连续失败；用户 rerun 的单卡修复成功。稳定在 09:00 前自动出刊仍未实现，不能用一次手动恢复替代稳定性验收。
- 任务内恢复无法解决平台未启动或延迟启动。10 月 29 日 05:36、09:02 及 13:52 生成均未成功发布，后续定时启动和 09:00 可读目标仍需持续观察。
- 此前全量研究探针的访问障碍及本轮定向修复分别记录。不同批次的本机观察不能代表生产全量覆盖。[来源覆盖记录](docs/source-coverage.md)。Vercel CLI 现有 token 无效，未独立读取账号套餐和线上 cron 注册表；部署已接受仓库 cron 配置，Actions 补偿配置已上线。

## 最近完成

- 2026-12-24 09:30 修复明确年份的英文季度和吸纳动词等义误拒；日报编辑全量后一次有效局修，仍不合格的独立条目及其依赖按原有证据和身份校验拒稿，由现有候补补齐，不放松事实、引用、首条利率或终审。`4cdbb72` 上线及当日 r2 补刊成功。

- 2026-12-23 10:25 日报主修复已上线，12 月 23 日按原截稿点补发 20 张。后续页头循环、金额显示、终审等义句及混合利率报价排重通过本地验收，未重写补发版或更改额度。[实施与验收](docs/archive/2026-12-23-daily-reliability.md)。

- 2026-12-18 16:56 上线 `daily-events-v1`、同一截止点重跑的日历回退和首页更新（`7aaee3e`）。生产重跑从 72 条候选组版，住宅建设汇集 5 个来源合为一张卡，住宅签约汇集 4 个来源合为一张卡，失业金独立刊出。同一截止点出现日历缺漏时，保留上次已刊且通过校验的读数和排期，优先采用同口径的新值并标记取数不完整。本地为终审补充硬数据前值和预期值，明确独立硬数据卡的只读边界，修复速读句对超限的局修提示。上线首页默认英文并更新联系邮箱，阅读区两侧渐暗，新闻卡上、下沿在精确指针悬停时出现星点。[方案及验收](docs/archive/2026-12-18-daily-events.md)。

- 2026-12-16 13:13 完成本地日报去重和版式调整，保留原始归档。16 日 r2 预览用一条 PPI 解读替换旧周均报价，首条区分 MND 报价日和原文日期。[桌面](docs/validation/2026-12-16-compact-desktop.jpg) · [手机](docs/validation/2026-12-16-compact-mobile.jpg)。此前完成旧规则 [12 月 16 日日报 r1 补发](https://github.com/Freza00/us-housing-daily/actions/runs/49709374143)，20 条、终审修订，11:31 确认生产一致。新版本接入多源日历、硬数据明细、同版模型预算与补偿限制、基准证据和周健康报告。补采增加 7 天跨来源核对、成稿增量检查、双语速读首句检查和单期 15% 周健康预警。

- 2026-11-30 15:43 完成 `2026-11-30` 日报生产 `r2` 重出（run `46372137711` -> `d96c194`，20 条满额、10 翻页源 0 错、`daily-pool-v2` 与 `reviewer` 局修全通过），并落地日报补采 **7 天硬上限与重要性优先排序**：在 `collection-checkpoint.mjs` 与 `pipeline.mjs` 引入 `DAILY_BACKLOG_MAX_AGE_MS = 7 天` 封顶每源回看下界；在 `editorial.mjs` 的 `dailyPublicationEligibility` 拦截超 7 天补采（`backlog_expired`），在 `prepareCandidates`、`editorInstructions` 与 `selectItems` 统一优先当期在窗新稿并按重要性优先补采 7 天内漏网稿。

- 2026-11-30 14:49 完成 2026-11-30 周一低条目全链路根因修复及 `sol6.2-xh` 前十轮审计全部问题（第 9--10 轮均 0 P0，第 10 轮 1 项 P1 与 2 项 P2 均闭环）本地加固并收口：在 `news-core.mjs` 完成顺序结构化 XML 扫描器与 DOCTYPE／标签闭合栈良构校验；在 `sources.mjs` 完成 10 源 RSS 水位翻页、HTTP 304 聚合重定向保留实际 `res.url`、空分页与聚合重定向如实记录 `pages_fetched` 与 `raw_entries`、WAF `HTTP 202` 区分及 HTML 探活裁剪后证据检查与熔断；在 `editorial.mjs`、`daily-edition.mjs` 与 `issue-contract.mjs` 加固 `daily-pool-v2` 首条房贷利率契约（默认要求有效正文、`RATE_MOD_SRC` 闭集修饰语阻断关系从句借位、`RATE_PRED_SRC` 支持 `remained/stayed/held steady` 并排除裸 `lower/higher` 及连字符复合词，使真实冻结 MND 样本 `703089089466dfad` 离线作为唯一基准完成 `ready` 封版，并使全部 15/15 份冻结基准样本与 7/7 份 11 月已刊基准通过资格扫描），同时在 `daily-pool-v1` 保持旧国家与利率判定双向零漂移；在 `pipeline.mjs`、`public/app.js` 与 `verify-archives.mjs`/`validate.yml` 完成归档热备防错与 CI 归档基线门禁。

- 2026-11-25 12:05 来源采集写入入口轨迹、证据漏斗和健康度；聚合及全无日期的观测不推进覆盖水位。日报、周报和月报统一证据资格。新增多期体检、截止巡检摘要和中英文来源面板，完成 9 个目标源的定向修复及受限源治理。[来源与证据口径](docs/source-coverage.md)。

- 2026-11-23 16:28 方案 C 完成同 job 备用路由、终审四态与冷恢复、模型容量与停止点、周／月报自动 `r2` 首跑及停用模块清理。首轮终审修复将非 JSON 响应归入可重试错误，终审耗尽保留合格成稿。自动 `r2` 首次分配的 run 查询向前放宽 48 小时，按 `r1` 完成时间核对模型步骤并拒绝未知账本，门禁要求显式 `coverage_status: degraded`。同步 gate、恢复 CLI 和周／月报补偿调度文档。

- 2026-11-18 16:52 以 `eb01c8f` 上线默认模型切换 `gpt-6.2-sol`（`high` + `xhigh` `reviewer`）、日报首条房贷利率置顶、速读末尾 30 天官方发布前瞻及 `R1`--`R9` 加固，同步更新 GitHub Actions `LLM_MODEL` Secret 为 `gpt-6.2-sol`，并通过 `daily.yml`（run `44268419380` -> `b7f30e9`）刷新上线 `2026-11-18` 日报（`20` 条、首条 `7.58%` 按揭利率、完整双语速读与 30 天发布前瞻）。[上线验收](docs/validation/2026-11-18-sol62-rate-outlook-release.md)。

- 2026-11-18 16:05 完成 `opus5.5-high` 12 步行动方案（`R1`--`R9`）与 `sol6.2-medium` 复核修补：在 `editorial.mjs` 抽出 `isBenchmarkRateStory` 与 `buildReviewDraft`、强化 `createReviewRepair` 局部提示与未展示条目/元数据防护、支持生成期 `strictOutlookDates` 日期窗口校验与 `prepareReview` 局部 `outlook` 回退；在 `pipeline.mjs` 实现 `pickFallbackRate` 10 天时效封顶、`insufficientIds` 防回流、多候选迭代利率救回与 `_diagnostics.rate_pin`、单进程与跨进程一致的 `writerExhausted = !!partialEdition`、冷恢复 `savedReview.fallback_reason` 保留及 `outlook_fallback` 诊断；在 `release-calendar.mjs` 新增 `outlookAllowedDates`／`outlookDateMentions`，在 `daily-edition.mjs` 记录 `outlook_fallback`，新增 11 项回归测试并更新 `AGENTS.md`、`README.md` 与 `ROADMAP.md`。

- 2026-11-18 12:15 新增日报两项编排与写作规范：在 `config/sources.json` 新增 `mnd-rates`（`Mortgage News Daily — Rate Watch`）并与 `freddie-pmms` 标记 `rate_benchmark: true`，在 `pipeline.mjs`、`editorial.mjs`、`daily-edition.mjs` 与 `issue-contract.mjs` 全链路固定日报 `items[0]` 为最新美国房贷利率（含假日后最新利率回退准入与首卡保护）；新增 `scripts/lib/release-calendar.mjs` 提供确定性 30 天美国住宅与宏观官方发布日历，在 `editorial.mjs`、`daily-edition.mjs`、`issue-contract.mjs` 与 `public/app.js` 实现日报 `executive_summary.outlook`（`{ text, text_en }`，独立 `<= 240` 中文字 / `<= 150` 英文词预算）双语生成、终审、数字核验与前端末段渲染，并同步更新 `AGENTS.md`、`README.md` 与 `docs/source-coverage.md`。

- 2026-11-18 11:07 将 `editor` 与 `writer` 阶段默认模型切换为 `gpt-6.2-sol`（`reasoning_effort: "high"`），并在 `writer` 后新增 `reviewer` 终审阶段（`gpt-6.2-sol`，`reasoning_effort: "xhigh"`）；更新 `llm-client.mjs`、`pipeline.mjs`、`editorial.mjs`、`model-references.mjs`、`issue-store.mjs`、`artifact-recovery.mjs`、`restore-issue.mjs`、`publish.mjs`、`evaluate-models.mjs`、`probe-model.mjs`、`.env`、`.env.example`、`.github/workflows/{daily,weekly,monthly}.yml` 及项目文档，使主用与备用 key 通道在三阶段均共享自动粘性切换与确定性复验。

- 2026-11-17 20:21 以 `3860ee5` 上线分层覆盖降级（`coverage_reasons`）、前端诚实 `coverageNote` 文案及周／月报单次受限 `r2` 自动快照补全修订机制，更新 `README.md`、`AGENTS.md`、`docs/RECOVERY.md` 与 `weekly.yml`/`monthly.yml`/`vercel.json` 补偿调度，保持 `daily` 不自动回溯改刊、周 48h／月前 3 工作日上限、`r2` 独立预算与 `<= r2` 硬边界。[上线验收](docs/validation/2026-11-17-coverage-tiering-release.md)。

- 2026-11-17 16:52 以 `bedc6de` 上线日报写稿池 `"reserve": true` 标记与速读摘要主选限制、预算内局修及坏卡联合修复；以 `59f79bb` 从冻结原料 `14215872914` 通过备用端点补刊 `2026-11-16`（`20` 条、`176` 字速读）并按 `materialFingerprint` 对齐 `11-17` 快照边界；再以 `daily.yml -f force=true -f use_backup=true`（run `44048928283` / `0094946`）刷新 `2026-11-17`（`19` 条、含 `18` 条 `11-16` 新闻、完整双语速读）。[上线验收](docs/validation/2026-11-17-daily-summary-and-backfill-release.md)。

- 2026-11-17 13:40 以 `bcf5cf4` 上线主通道故障自动粘性切换备用、切换前免污染 `invalidJson` 保护、双密钥完整脱敏及三类工作流单次手动 `use_backup=true` 开关，保持主 Secrets、3 次阶段额度、`660000 ms`、`reserved_ms` 与 `ruleDigest` 边界；并执行 `weekly.yml -f force=true -f use_backup=true`（run `44007345875` / `630cbdf`）一次性发布 `2026-11-09` 周报（20 条、3 条主线），CI 与 Vercel 部署均已通过。[上线验收](docs/validation/2026-11-17-backup-failover-release.md)。

- 2026-11-17 05:42 晨间自动日报（run `43961862058` / `86daed5`）通过原主通道 `aineapi.com` 自动生成并上线 `2026-11-17` 日报 r1（20 条、`evidence-refs-v2`、`editor` 2 次 + `writer` 1 次），验证 `c9ed058` 机制修复生效。[上线验收](docs/validation/2026-11-17-backup-failover-release.md)。

- 2026-11-16 11:47 以 `3b7346a` 与 `c9ed058` 提交、同步开源并部署历史台账 ID 投影隔离、去重边与语义字段联合局修、`evidence-refs-v2` 缩写保护拆句及 `evidenceRefs` 专用字段顺序示例／`manufactured housing` 标签词表指引；本地与 CI `389／389`、Vercel 代码部署均已通过，今日线上出刊待上游 `aineapi.com` 恢复。[状态记录](docs/validation/2026-11-16-editor-repair-status.md)。

- 2026-11-12 16:20 以 683091f 提交、同步开源并上线原文编号、冻结前局修、主事件分类、双目标计数和补文原因诊断；原 16 条与周月报保持，CI／Vercel／生产双语回归通过。[验收](docs/validation/2026-11-12-editorial-mechanism-release.md)。

- 2026-11-11 11:33 以 aadaef3 发布 11 号人工 r3 的 20 条，以 b1b02dc 同步开源并上线补文主体、地域证据及跨期就业快报机制修复；原 19 张好卡及账本保持。CI、Vercel 和双语生产回归通过。[验收](docs/validation/2026-11-11-review-release.md)。


- 2026-11-11 10:25 以 9555175 补发 11 号人工 r2 的 20 条，再以 fbfaae3 同步开源并上线主备稿封版、美国范围、固定原文窗口、稀缺板块补文优先与冻结事件台账。保留原账本与真实 BTR 缺口，后续自动稳定待观察。[验收](docs/validation/2026-11-11-workflow-release.md)。

## 最近验证

- 2026-12-24 09:30 本机全量 653／653 通过，237 份历史归档对照无差异（42 份 v2 通过，187 份旧格式原判不变）。回放真实 72 条生产候选及备份通道局修，合法季度与吸纳事实通过，故意改错后只有该条被隔离。生产工作流 51481469815 成功；20 条、选稿缺额 0，`check-publication.mjs daily` 返回 `online_verified`，首页、latest、归档、索引四路一致。

- 2026-12-23 10:25 主修复 645 项回归、236 份归档对照和生产四路通过。收尾全量 650／650，无跳过。含补发版的 237 份归档验证报告逐字节一致，v2 通过 42／42，187 份旧格式维持原判。重放 70 条补发决策，首条报价保留，重复报价不占候补，含两张硬数据仍选满 20 张。复验两条终审误拒、20 个错误改写、Chrome 页头两轮和中英文金额显示。

- 2026-12-18 16:56 `f725424` 发布后，站点四路响应与仓库一致。自动终审首次修订越权修改只读硬数据卡，随后提交 6 个中英文句对，超出 4 对上限，最终回退保留成稿。独立 xhigh 完整审读通过。本地重放 3 份生产错误响应，修正后准确识别只读卡越权与句对超限，未再次调用付费模型。`7aaee3e` 提交前本机 `npm test` 605／605，无跳过。快进至 `5f5ff3a` 后，233 份归档的基线和改后校验报告逐字节一致，v2 通过 38／38，187 份旧格式维持原判。离线复演 14 期原稿，覆盖 32 行硬数据。12 月 18 日真实材料模拟三阶段送审和成稿各 17 张，住宅建设原 4 个位置合为 1 张。用 12 月 18 日 r1 快照验证 7 种重跑场景，日历全断时 13 条读数和 82 条排期逐条保留。三期断流与正常取数复演共覆盖 32 条读数和 236 条排期，均无缺失。实测 1440、1280、390 和 320 px 视口的中英文显示与交互，核对默认英文、邮箱、两侧渐暗、悬停星点、触屏及减少动效。

- 2026-12-16 13:13 本地 `npm test` 554／554，231 份归档相对变更前零差异，v2 通过 36／36，原有 187 份旧档维持原判。16 日 r2 内存组版通过发布契约，模拟覆盖满额、稀缺及首条失败替补。浏览器离线实测 1280、390 和 320 像素下中英文、筛选和刊期切换，未额外调用付费模型。此前 `6178311` 在 12:26 的 547 项回归及 sol6.2-xh 复核通过。12 期线上副本兼容，855 条候选与 239 张刊出卡片配对，9 条补采按预期处理。16 日 71 条候选用模拟回答验证局修和冷恢复，周健康脚本只读线上确认 4／20 触发提醒。上周 6 期准时回执齐全，实源预览已检查桌面与移动端。

- 2026-11-30 15:43 本地 `npm test` 469/469 全部通过（0 失败 / 0 跳过，新增 7 天补采边界、`sourceLower` 封顶解除老旧水位死锁、`prepareCandidates` 当期优先与重要性代理分排序及 `selectItems` 重要性优先／同星级当期优先单测）；基于 `HEAD`（`d96c194`）执行 216 份历史归档（含新版 `2026-11-30` `daily-pool-v2` 归档）基线核验 `json_errors: 0`、`diffs: []`；`git diff --check` 通过。生产实测验证 run `46372137711`（`d96c194`）全链路成功，`check-publication.mjs daily` 返回 `online_verified`。

- 2026-11-30 15:02 本地与 GitHub Actions `Validate Pipeline` CI（run `46370292780`，Node 22）`npm test` 均 468/468 全部通过（0 失败 / 0 跳过）；单条真实 `state/inputs/daily-2026-11-25.json` MND 样本 `703089089466dfad` 离线作为唯一基准完成 `ready` 封版，全量扫描 15/15 份冻结基准与 7/7 份 11 月已刊基准均通过 `isQualifiedLeadRateStory`；基于 `origin/main`（`e5afc2f`）执行 CI 同款历史归档基线校验，全部 216 份具名归档（29 份通过：21 份 `editorial_schema: 2` 全过 + 8 份旧 schema 通过；187 份旧档维持原基线）`json_errors: 0`、`diffs: []`；Vercel Production 部署 `8159187612`（`83972f5`）`success`，线上 `https://news-agent-mu.vercel.app/` 9 路核心资源与数据（`/`、`/app.js`、`/style.css`、`/data/latest.json`、`/data/dates.json`、`/data/2026-11-30.json`、`/data/weekly/latest.json`、`/data/weekly/dates.json`、`/data/monthly/latest.json`）SHA-256 逐字节一致，`node scripts/check-publication.mjs daily` 返回 `online_verified`；新规则在生产 Actions runner 的实况待下一工作日定时出刊连续观察至少 2 期。

- 2026-11-25 12:05 本地 `npm test` 447 项通过，`node --check public/app.js` 与 `git diff --check` 通过。210 份具名归档文件散列及校验结果经 `cmp` 逐字节一致，23 份 v2 全过，187 份旧档保留基点结果。18 期只读体检完成。Chrome 桌面和 390 px 视口通过中英文顶部告警、完整来源面板和宽度检查。本机定向巡检 28 源，9 个修复源通过严格抽样，另独立核验两条公司 IR 备用；生产 runner 尚待复测。

- 2026-11-23 16:28 本地 `npm test` 435 项通过，0 失败、0 跳过。新增用例覆盖周报终审三次 HTTP 200 HTML 后保留成稿、早建 run 中迟发模型步骤阻断自动 `r2`、缺失覆盖状态时拒绝自动修订。基点 210 份归档逐文件运行 `validateIssue`，前后结果逐字节一致，23 份 v2 全通过。受保护路径差异检查、`.env` SHA-256 和 `git diff --check` 均通过。16:14 的小额模型探针在主通道以 `high` 与 `xhigh` 均收到 HTTP 200 和完整 JSON。

- 2026-11-18 16:52 隔离发布区、主工作区及 GitHub Actions `Validate Pipeline` CI `npm test` 均 `440 / 440` 通过（0 失败 / 0 跳过），209 份归档文件（`v2: 22`、`v1: 187`）`validateIssue` 100% 通过；Vercel Production `7878222128`（`eb01c8f`）与生产构建 `44268419380`（`b7f30e9`）均为 `success`，实测验证 `writer` 主通道超时自动粘性切备用单卡局修及 `reviewer` 耗时触顶非破坏性回退；`https://news-agent-mu.vercel.app/` 6 路核心资源与 `2026-11-18` 数据 SHA-256 与 `b7f30e9` 逐字节一致。[上线验收](docs/validation/2026-11-18-sol62-rate-outlook-release.md)。

- 2026-11-18 16:05 执行 `opus5.5-high` 行动方案与 `sol6.2-medium`（`gpt-6.2-sol`，`effort: "medium"`）代码审计验收：`node --check` 语法检查全过；全套单元测试 `npm test` `440 / 440` 全部通过（0 失败 / 0 跳过，新增 `T1`--`T10` 覆盖多候选利率救回、10 天回退时效封顶、`insufficient_evidence` 防回流、`outlook` 越界日期拦截与 `prepareReview` 局部回退、`outlook_fallback` 诊断、单进程 `writerExhausted` 仍执行 `reviewer`、冷恢复 `savedReview.fallback_reason`、`createReviewRepair` 最小化负载与未展示条目/元数据拦截）；全量 41 份历史归档 `validateIssue` 核验保持 `v2=1/1 passed (0 failed), legacy_v1=40` 零破坏。

- 2026-11-18 12:15 单元测试套件 `npm test` `429 / 429` 全部通过（0 失败 / 0 跳过，新增日报 `items[0]` 房贷利率置顶与假日后最新利率回退准入、`assembleDailyEdition` 首卡按揭利率候补保护、30 天官方发布日历 `outlook` 独立预算与数字校验、前端 `.brief-outlook` 中英双语渲染共 4 项测试）；在线探测 `https://www.mortgagenewsdaily.com/rss/rates` 验证 `HTTP 200 text/xml` 返回日更按揭利率流且 `extractArticle` 完整提取正文与时间戳。

- 2026-11-18 11:07 单元测试套件 `npm test` `425 / 425` 全部通过（0 失败 / 0 跳过，新增 `reviewer` `xhigh` 卡片与摘要局部修订、确定性数字复验及主备自动粘性切换回归测试）；运行 `node --env-file=.env scripts/probe-model.mjs` 实测 `gpt-6.2-sol` 在 `high` 与 `xhigh` 两档推理强度下的在线兼容性：主通道 `ne.aineapi.com` 返回 `HTTP 503 model_not_found` 时自动粘性切换至备用通道 `api.openai.com` 并均以 `HTTP 200`、`finish_reason: "stop"` 返回有效 JSON。

- 2026-11-17 20:21 隔离发布区、主工作区及 Node.js v22.23.4 CI（run `44081597651`）`npm test` 均 `423 / 423` 通过（0 失败 / 0 跳过）；Vercel Deployment `7852946311` 为 `success`，线上 `/app.js`（SHA-256 `564d32494c750649dd676908fdfbb20f7f25318e6aeaa70ff40a984e86aeefcf`）与 `3860ee5` 一致，`check-publication.mjs daily` 返回 `online_verified`；Playwright Desktop（`1440x900`）ZH/EN 日／周报与 Mobile（`390x844`）ZH/EN 日／月报共 8 场景渲染均 `0` 报错、`0` 警告、`0` 横向溢出，页面已无“补齐后可更新”失实文案。主工作区 `76` 个受保护文件零改动。[上线验收](docs/validation/2026-11-17-coverage-tiering-release.md)。

- 2026-11-17 16:52 隔离发布区、主工作区及 Node.js v22.23.4 CI（run `44046859898`）`npm test` 均 `419 / 419` 通过（0 失败 / 0 跳过）；`bedc6de`、`59f79bb`（`2026-11-16` 补刊）与 `0094946`（`2026-11-17` 刷新）Vercel 部署均为 `success`；`check-publication.mjs daily` 返回 `online_verified`，线上 `12` 路资源 SHA-256 与 `origin/main` 完全一致，Playwright Desktop（`1440x900` ZH/EN）与 Mobile（`390x844` ZH）切换 `2026-11-16` / `2026-11-17` 渲染速读摘要均 `0` 报错、`0` 横向溢出。主工作区 `76` 个受保护文件零改动。[上线验收](docs/validation/2026-11-17-daily-summary-and-backfill-release.md)。

- 2026-11-17 13:40 隔离发布区、主工作区及 Node.js v22.23.4 CI（run `44007122385`）`npm test` 均 `408 / 408` 通过（0 失败 / 0 跳过）；`86daed5`（2026-11-17 日报）、`bcf5cf4`（代码）与 `630cbdf`（2026-11-09 周报）Vercel 部署均为 `success`；`check-publication.mjs daily` 返回 `online_verified`，11 路生产资源 SHA-256 与 `origin/main` 完全一致，Playwright Desktop（`1440x900` ZH/EN 日/周报）与 Mobile（`390x844` ZH 日/周报）渲染均 `0` 报错、`0` 横向溢出。自动切换生产实况触发待后续观察。[上线验收](docs/validation/2026-11-17-backup-failover-release.md)。

- 2026-11-16 11:47 隔离发布区、主工作区及 Node.js v22.23.4 CI（`43798958623`）各 389／389 通过，Vercel `c9ed058` 部署 `success` ；对 `43792530578` 冻结的 60 条实样复测 `evidence-refs-v2` 日期／头衔缩写合并干净生效（11 条无回退）。`43799056363` 与 11:42／11:45／11:47 CST 本机实测确认 `aineapi.com` 连续 Cloudflare `HTTP 522`／超时阻塞；2026-11-16 线上出刊及网页渲染尚未验证。[记录](docs/validation/2026-11-16-editor-repair-status.md)。

- 2026-11-12 16:20 主工作区、发布副本及 Node.js v22.23.4 CI 各 381／381；17 路生产散列、15 场景／39 个语言状态通过，0 页面异常／溢出；430 个非目标远端文件与原工作区 253 个保护路径保持。[证据](docs/validation/2026-11-12-editorial-mechanism-release.json)。

- 2026-11-11 11:33 主工作区、发布副本及 Node.js v22.23.4 CI 各 360／360；生产 16 路散列、15 场景／39 语言状态通过，0 页面异常／溢出。原工作区 253 个保护路径与 174 个缺失保持，零新模型请求。[证据](docs/validation/2026-11-11-review-release.json)。


- 2026-11-11 10:25 发布副本和 Node.js v22.23.4 CI 各 340／340，16 路生产散列与 39 个语言状态通过；来源四入口成功，BTR List 原站 403 单列。415 个远端非目标文件及原工作区数据／状态／样式保持。[证据](docs/validation/2026-11-11-workflow-release.json)。

- 2026-11-11 10:01 主工作区与生产 0cdcaf2 隔离副本各 337／337，真实 3 条 editor／4 条 writer 小额探针通过；本地 24 个语言状态通过。11 号原始附件两种回放得到 20 条，人工测试候补逐条标注，零生产写入；253 个保护路径及原 174 个缺失保持。[证据](docs/validation/2026-11-11-daily-workflow.json)。

## 已定位问题

11 月 16 日自动构建（`43764655343`／`43784252396`）因 `recent_coverage` 历史 ID 传入模型并引发 `duplicate_of` 全量重试，加之 `national + asset_location` 空短锚及 `Rd.` 拆句未通过校验而耗尽 `editor` 3 次预算；`3b7346a` 修复后试跑 `43792530578` 清零了重复引用与 `Rd.` 报错，但受上游流报错及 `240s` 超时影响未能进入局部修复，并暴露 `evidenceRefs` 提示缺新字段示例与 `manufactured housing` 词汇缺口；`c9ed058` 补齐后重跑 `43799056363` 在 `editor` 阶段遇 `aineapi.com` 连续 Cloudflare `HTTP 522` 源站超时阻塞。

10 月 29 日早间两轮均采到 57 条候选，05:40 连接中断，09:04 选稿返回未知 ID 后失败；13:52 的追加调度同样未成功发布。首轮缺少逐次调用记录，无法完整解释其 3 笔记账。29 号现已编辑恢复并上线；自动全链路及定时启动仍待验证，不能将补稿发布等同于调度已修复。

10 月 21 日起旧模型路由返回 get_channel_failed／model_not_found，重试后构建退出；采集和触发正常。[起点日志](https://github.com/Freza00/us-housing-daily/actions/runs/39526464861)。
