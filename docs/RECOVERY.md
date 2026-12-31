# 固定版本恢复与交付核验

新版本本地规则及上线验收见[交付与日历说明](delivery-calendar.md)。

恢复先判断本期是否已有合格归档或 ready 候选，再补未完成阶段。全期覆盖遵循分层口径（`snapshot_gap`、`required_source`、`section_lead_gap` 和日报 `market_data_gap`），非必需来源失败或已有入选稿件栏目的部分候选漏斗损耗不把整期标记为 `degraded`；已冻结或已发布归档不得向页面承诺无条件“补齐后可更新”。普通补偿不为日报或非快照缺口的 `degraded` 重新选稿。自动执行沿用北京时间日历守卫；周／月报仅开放有严格上界的单次自动 `r2` 快照补全修订：要求已有有效归档 `edition.revision === 1`、`coverage_status === 'degraded'`、归档 `_diagnostics.coverage_gaps` 非空、以当前 `state/snapshots/` 与检查点重算的 `coverageGaps` 降为 0，且在有限窗口内（周报为截稿后 48 小时内工作日，月报为次月前 3 个工作日）；`r2` 使用独立阶段目录与 1,500,000 ms 总预算及全期 12 次、每阶段 5 次请求账本，永不触发 `r3`，日报永不自动反向重改。保留已有显式 FORCE_RUN 工作日手动接口，指定 revision 时不丢失该许可，周末始终退出；不用历史 PUBLISH_NOW 绕过发布日历。

日报自动恢复读取主分支同一截稿点之后的 Actions 运行、步骤和诊断附件。只有能核对工作流、运行尝试、提交和成对请求记录，且能确认选稿内容额度耗尽时，才用 `editor_content_exhausted` 提前停止自动派发。仅通过日历守卫的后续运行不证明交付。缺少诊断时仍执行原有次数上限和恢复账本校验。先检查生产四路与实际阶段，禁止靠重置旧账本重试。

自动修订的 gate 只写 `ISSUE_AUTO_REVISION`。恢复 CLI 重新检查归档与覆盖窗口，优先恢复可信的 `r2` 附件或有效本地阶段。首次分配要求有可信的 `r1` 完成时间，且该时间起无未决模型步骤。附件过期、损坏或后续步骤无最终账本时拒绝新额度。恢复或分配通过后才写入 `ISSUE_REVISION=2`。

## 阶段事实源

`state/issues/<kind>/<period>/r<revision>/` 保存 `manifest.json`、`prepared.json`、`editor.json`、`cards.json`、`metadata.json`、`reviewer.json`、`ready.json`。prepared 冻结实际证据、稳定 ID、原始采集增量和前置版本；cards 只保存通过逐稿校验的卡片，metadata 绑定完整入选集合，reviewer 保存 `gpt-6.2-sol`（`xhigh`）终审结果及校验通过的修订后成稿；ready 包含完整合格刊物和发布所需增量。

终审阶段落盘状态为 `pass`（通过）、`revise`（修订并复验通过）、`fallback`（已进入终审调用但失败）或 `skipped`（安全封版、预算或截止条件阻止终审启动）。后两态复用已验证 writer 成品，记录固定 `reason`，Actions 只用状态与固定原因告警。旧检查点中的 `pass` 加 `fallback_reason` 在内存解释为 `fallback`。

manifest 记录身份、规则及模型指纹、阶段散列和逐次调用账本。普通重试固定 revision。显式建版使用 `FORCE_RUN=1` 且不指定 `ISSUE_REVISION`，周／月报自动 `r2` 按前述条件单独审批。GitHub 新修订号结合 run ID／attempt 分配，允许非连续增长，防止上次附件全部丢失后误用旧号。指定 revision 始终恢复该版，不重置其额度；该版附件缺失、过期或规则不兼容时明确失败，不自动换号，有效同版本地阶段／已刊归档可继续使用。

新刊标记 `editorial_schema: 2`，要求双语概览／主线、脚本归栏一致性；同一归栏函数用于选稿前与成品验证。语义字段和双语契约改变规则指纹，不给旧冻结附件重签、不自动迁移旧刊或已耗尽账本；旧已刊归档保持原契约，英文缺失仅在界面明确提示。

候选增补与有界补文复验只发生在 prepared 冻结之前；快照保留 candidate_preparation 的初始、尝试、合格和排除数量。已经冻结的同版不因少于 20 条重新补选或追加 editor 调用；候选集合变更须遵守新修订、规则散列和账本保护。

中文摘要按规范化后的全部非空白 Unicode 字符计数，目标约 200、上限 250；英文摘要最多 150 个空白分隔词。先独立检查完整双语 metadata；全部摘要句和主线通过内容校验、唯一问题为摘要长度时，保留中英文共同的最长连续完整句前缀并全量重验，坏卡不阻止保存该 metadata；不截句、跳句或删卡，首句超限仍失败。裁剪计数保存于合格 metadata，恢复后进入 `_diagnostics.writer_validation.summary_shortening`；已刊内容校验保持严格，不会在检查归档时自动裁剪。

恢复时先逐卡检查最终规范化形态，并独立检查摘要／主线。失效卡片从可复用集合移除，无效 metadata 记为空；仅修缺口，保留合格卡片、冻结证据及原调用账本。未知／重复卡片编号、集合指纹不符和附件散列损坏仍直接拒绝，不作为普通内容错误忽略。

同版最多 12 次、每阶段最多 5 次请求，合计模型耗时预算 1,500,000 ms。Actions 从 job 首步计时，第 30 分钟停止模型请求，第 35 分钟到达 runner 上限。局部纠正与传输重试共用该预算；账本中的未结束请求按预留时长计算。附件缺失或较新的运行已开始模型阶段却没有最终账本时，相关阶段标记 budget_unknown，禁止新请求；已验证缓存和 ready 仍能使用。不要清空 manifest 绕过上限。

恢复合并 pending 时仅去除完整对象完全相同的 source_health 观测，保留不同时间、状态与覆盖区间。生成与发布的输入快照使用同一规则，避免重复恢复使覆盖信息倍增；发布旧冻结候选时只物化精简后的输入文件，不改 ready、payload、阶段散列或调用账本。白名单文件超过 GitHub 100 MiB 限制时在 commit／push 前明确拒绝，须先定位数据膨胀，不通过清账本或重新生成绕过。

阶段附件和交付收据忽略 Git。Actions cache 只加速；恢复下载须通过仓库、分支、工作流、期号、截止点、规则、模型和散列检查。只接收当前仓库 main 的 schedule／workflow_dispatch／repository_dispatch 产物，拒绝 PR 或外部仓库附件。附件过期／损坏须报告，不静默更换网页证据。

## 新日报的写稿池与封版

新日报使用 evidence-refs-v3 编辑协议：原文编号映射随 prepared 冻结，只覆盖实际提供的标题和 普通 1,000、研究 1,200、MND 和 PMMS 基准 1,800 字符窗口。v3 以 Intl.Segmenter 和商业／地址缩写保护拆句，不支持跨句区间或标题与正文拼接；v1／v2 归档与冻结版仍按原拆句和绑定规则校验。旧 prepared 只有快照级协议标记时，按该标记分派，不重新编号。模型选择主事件与范围证据号，程序绑定原文、核对短地域锚和角色、派生资本属性；主编号和 keep 结构完整时，将坏去重边与全部保留稿的语义／证据错误联合局修。纯字段错误锁定 keep、importance、capital_focus、reason 和 duplicate_of；只有坏边条目可额外显式修改 keep、duplicate_of、reason，未知引用清空时必须 keep:false，不能清空后保留放行。修复提示包含关联字段组及短锚实际命中的证据编号；合并后复验整批去重图与全部语义证据。字段未通过不得保存 editor，纯字段错误不能改成拒稿。范围 non-us 和 unclear 各自保留排除／未验证原因。三次 editor 内容机会耗尽仍不合格时保留 prepared／诊断，不启用编辑子集封版。冷恢复与最终验收共用绑定检查；任一新协议标记存在时要求顶层和全部卡片协议一致，并且必须保留 writing_policy、美国范围和选稿／写稿门禁。旧刊继续旧契约，旧冻结附件不在新规则下改签。

新日报使用 writing_policy=daily-pool-v2。editor 一次评估完整冻结候选，market_scope=us 才进入写稿池；海外主题必须有美国标的原文方可保留。`daily_card_policy=daily-cards-v1` 从冻结日历确定独立硬数据卡数 `N`。写稿池最多 `26 - N` 条，主选最多 `20 - N` 条，候补在 writer 输入标记 `reserve: true`。卡片仍覆盖全部输入，executive_summary.sentences 仅能概括并引用主选，cards／metadata 的 selected_digest 仍绑定整个池。最终刊出集合与写稿池分别记录，不通过改变 selected_digest 为临时换稿重开额度。

日报 writer 只输出卡片文本，原文引用由程序绑定。每条数字在实际提供的前 1,800 字符正文及原始标题中核对，百分比核对同值单位。短英文原文节选仅是展示片段，全部中文事实的核查窗口与其区分。周／月报维持原引文 ID 协议。

逐卡保存后，主选好稿优先保留；合格候补按同栏目同资产、同栏目、其余次序递补。预算内补足原主选数且速读合格后结束写稿。摘要引用候补、数字未证实或英文缺失时显式进入 3 次内容机会及时间预算内的局部修复，已保存好卡不丢失。仅摘要失败时只发送实际主选证据与错误原因，不重写卡片；同时有坏卡时联合修复，摘要引用和 original_evidence 仍限制为主选。冷恢复已集齐写稿池卡片而 metadata 为空时仅修摘要；修复通过后覆盖 metadata.json，并保留合格裁剪诊断。

请求失败且已有合格成果，或进入交付预留点时，允许按门槛不足额封版：原重要稿（4／5）全部保留，有稿栏目不清空，刊出不少于主选 80%，缺口不超过 3 条。结构不明的本次回答不进入卡片缓存，已有可信成果仍可封版；文件或冻结散列故障继续阻断。

metadata 从原合格版本投影到最终刊出集合，引用未刊稿的完整中英句对移除。若主选卡片被替换后没有剩余句对，预算内继续联合修复坏卡与摘要，不因 metadata 文件存在而静默放行。内容机会、请求或时间预算耗尽、断流或 budget_unknown 冷恢复时，没有合格速读仍可按原门槛封版 20 张或不足额好卡，executive_summary 为 null、summary_status 为 unavailable；账本不明时零新增请求。该例外只适用于新日报，周月报及旧刊仍使用原契约，历史无摘要日报归档不受影响。

新日报的 `writing_plan.stage_losses` 分列选稿、写稿和终审损耗。终审 `review_drops` 中的同栏候补数只表示规则上可替换，不能据此绕过终审自动上稿。最新当期 MND 基准首次成稿校验未通过且已有合格替补时，至多优先局修一次，并保护终审预算。

selection_target 固定为 20，selection_count／selection_shortfall 记录选稿结果；content_target／writing_plan 仍以原主选数记录写稿计划及封版缺口，不能将两个目标合并。补文漏斗按 bucket 保存 readable 和 rejected_reasons；仅 insufficient_evidence 记正文缺口，invalid_date／unverified_update 另列时效未验证，after_cutoff／outside_publication_window 不是正文故障。

独立硬数据卡由冻结值组装，发布时完整重算比对。`writing_plan` 的 `planned` 和 `pool_size` 含独立硬数据卡，`market_cards` 记录加入的卡数，PMMS 并入首条不另计数。保留暂缓稿及替换关系，来源及栏目计数按最终刊出集合重算。暂缓稿留在原期号诊断与原料快照；封版后普通重试只核验交付，不自动补发或迁移到下一日，不自动创建新的生成额度。

近期事件台账随 prepared 冻结并保留原稳定 ID；模型只接收不含 ID 的白名单可读投影，历史同一事件无增量时用 keep:false、duplicate_of:null，去重边只指向本批短编号。对标题可识别统计月的通用 Jobs／Employment Report，自动选稿检查同月报告是否已刊；若保留跟进，novelty_evidence 必须是实际输入中的新增就业数据原句，写稿和冷恢复还检查新增数值是否进入成品。独立行业研究和不同统计月不合并。发布器另以远端此前 4 个工作日归档执行同一检查，人工 ready 也不能绕过；失败保留候选，不能清空台账或重签旧冻结附件。此规则不是通用语义去重器。

补文优先桶与最终语义分类分别执行：优先桶只采用明确的标题主体资产。market_evidence 核对原文匹配位置和总部背景范围，合法美国标的不因城市未在名单而拒绝；只截取总部城市也不能作为标的所在地证据。原冻结版仍按原规则恢复，不直接重签规则散列。

## 执行阶段

以下命令展示当前工作日期的操作接口。生成使用已有环境配置；发布 `--push`、工作流 dispatch 和 redeploy 均会改变外部状态，执行须已有对应授权。实际执行记录与已验证范围以 ROADMAP.md 和对应发布验收为准。

```bash
# 用既有密钥环境，顺序执行；同版后续阶段不重新补文或选稿。
PIPELINE_UNTIL=prepared node --env-file=.env scripts/build.mjs
PIPELINE_UNTIL=editor node --env-file=.env scripts/build.mjs
PIPELINE_UNTIL=writer node --env-file=.env scripts/build.mjs
PIPELINE_UNTIL=ready node --env-file=.env scripts/build.mjs

# ready 包已存在时不需要模型凭据；无 --push 只核验生产。
node scripts/publish.mjs daily
node scripts/publish.mjs daily --push

# 只读：当前期生产内容及 GitHub 执行状态；不 dispatch、不通知。
node scripts/check-publication.mjs daily
```

周／月生成入口为 `build-weekly.mjs`／`build-monthly.mjs`，恢复、发布、观察入口的 kind 参数改为 weekly／monthly。NEWS_STATE_DIR 可选择独立恢复状态目录；测试、dry-run 或历史时间仍必须使用隔离 data/state。固定版本命令可同时设置 `ISSUE_REVISION`、`EXPECTED_PERIOD`、`EXPECTED_CUTOFF`，期号或截止点不再匹配当前日历时立即停止。

GitHub 工作流先调用 `restore-issue.mjs <kind>`，用 `GH_TOKEN` 读取附件。手动输入 revision 留空选最新，period 为 YYYY-MM-DD（日报／周报）或 YYYY-MM（月报），cutoff 为 epoch 毫秒。后续步骤传递 prepared 输出的身份，防止排队跨日后变成另一刊。恢复需要 contents:write 和 actions:read；Git 推送采用仅在子进程存在的认证头，不把 token 放到命令参数或候选包。

主备 LLM 凭据使用独立 Secrets：主通道为 `LLM_API_KEY`／`LLM_ENDPOINT`，备用为 `LLM_BACKUP_API_KEY`／`LLM_BACKUP_ENDPOINT`；备用地址留空时使用 `https://api.openai.com/v1/chat/completions`。三类工作流的 editor／writer（`gpt-6.2-sol` `high`）与 reviewer（`gpt-6.2-sol` `xhigh`）均传入主备配置，定时、repository_dispatch 和默认手动运行都先走主通道；备用 Key 非空且主备地址／Key 组合不完全相同时启用自动故障切换，不覆盖原主 Secrets。

主通道在获得完整有效模型 JSON 前出现网络、超时、流、截断／无效 JSON 或任意非 2xx HTTP 错误（含 522、5xx、429、408、401／403、insufficient_quota、get_channel_failed），立即在客户端内标记使用备用；在剩余额度允许时，下一次重试及同实例后续调用直接走备用。Actions 通过 `GITHUB_ENV` 的 `LLM_ACTIVE_ROUTE=backup` 将选择传给同 job 的后续阶段进程。完整 JSON 已返回后的业务／证据 validation 错误仅在当前通道局修，不触发切换。未配置可用且不同的备用，或已走备用时，永久 HTTP 错误仍快速失败。

切换不新增请求额度：网络重试、通道切换及内容纠错共用每阶段最多 5 次、同版最多 12 次和 1,500,000 ms 账本。首次跨 origin 切换免退避，其余重试按 15／45 秒执行，且受剩余预算、交付预留和 job 停止点限制。独立 job 默认从主通道开始。同版同阶段、同一模型已记录主通道首段正文超时且备用随后完整返回时，恢复优先沿用可用备用通道，跳过账本中仍受永久错误限制的通道。原版的 `reserved_ms` 与 `ruleDigest` 保护继续生效。逐次诊断使用非敏感 `route: primary／backup`，主备密钥均完整脱敏。

本次需要直接使用备用时，可手动触发 workflow_dispatch 并传入 `-f use_backup=true`，让 editor／writer／reviewer 从第一次请求就使用备用并记为 `route: backup`。开关默认 false，显式开启时在 gate 之后校验备用 Key。Key 缺失或纯空白立即失败，校验通过后才写 `LLM_ACTIVE_ROUTE=backup` 和 `LLM_MANUAL_BACKUP=1`。只有手动显式备用允许在服务恢复后重试已记录永久故障的备用通道。主备 Secrets 始终独立接线，三阶段共享本版预算。

## 发布失败的处理

| 观察到的状态 | 恢复行为 |
| --- | --- |
| 日报独立候选在一次有效编辑局修后仍无法通过证据／标签校验 | 保留已验证独立决策；拒绝坏稿及以它为根的重复／同事件依赖稿，记录原因。全量身份、去重图或冻结证据不合法时仍按原严格恢复门槛，不发布未经验证的稿件，不增加请求额度。 |
| 编辑通过、写稿失败 | 原证据和决策不变，只补写作缺口。 |
| 周／月报 r1 因快照缺口记为 degraded，随后有限窗口内快照补齐 | `can-run.mjs` 仅写入 `ISSUE_AUTO_REVISION=2`。`restore-issue.mjs` 复算资格并通过账本检查后才写入 `ISSUE_REVISION=2`。流水线使用 `r2` 独立目录和预算重新采集、选稿、写作并交付。 |
| metadata 内容合格、仅摘要超长（可同时有坏卡） | 在内容校验通过后保留连续完整句、全量重验；合格卡片和裁剪后的 metadata 保留，模型只修坏卡。无法保留首句则继续失败／局修。 |
| 卡片通过、摘要有其他错误 | 只修摘要／主线，保留合格卡片；日报仅发送实际主选证据，预算内要求已刊速读合格。额度耗尽或账本不明时，可按原门槛保留无摘要好卡。 |
| ready 已就绪、推送失败 | 只恢复发布，不触发模型；远端无关变更最多刷新重试一次。 |
| 推送响应丢失 | fetch 并确认目标提交是否已在 main，避免再次发布。 |
| 归档已有、latest／索引／首页缺失 | 由同一归档修复派生文件，不重新生成。 |
| 新一期或更高 revision 已发布 | 拒绝旧候选覆盖；共享水位不倒退，新补采材料不删除。 |
| 仓库已更新、生产仍旧／超时 | 返回交付失败并保存收据；可再次只核验，已有配置和授权时可单独 redeploy。 |

交付必须同时匹配生产 latest、本期归档、日期索引，日报再核对首页 initial-data。收据记录内容散列、目标提交、核验时间及逐路由结果，不回写生产 JSON。相同内容重复确认不新增发布提交。

`--redeploy` 只接受配置于 VERCEL_DEPLOY_HOOK 的官方 HTTPS Deploy Hook。没有凭据时明确返回能力不可用，默认工作流不调用。此入口没有本轮真实权限或部署验收，不能据此声称已自动自愈；最终仍要求生产内容匹配候选。

## 截止观察边界

`check-publication.mjs` 区分任务未创建、排队、运行、失败、执行状态未知、任务成功但网站仍旧，以及候选可直接发布。日报 09:00、周报 15:00、月报 16:00（北京）后未核验成功记为 missed；工作流额度预留和只读观察使用同一目标。首次观察已在截止之后，即使网站现已正确，也不会声称此前准时；月报不再返回未定义的 policy_pending。

日报检查脚本默认只读。独立 Actions 工作流传入 `--resume` 时，满足恢复条件才补派一次。未注册外部 cron 或通知。现有 GitHub 调度整体未启动时，代码本身不会从外部唤醒；独立承载及告警启用另行落实。下一次生产工作流的阶段上传／恢复、实际 redeploy、连续 10 个工作日 09:00 SLA 都须单独验收。

## 旧规则候选与新代码的发布顺序

修改提示词或校验模块会改变 ruleDigest，不能直接给旧冻结版改散列。地域证据仅有大小写／直弯引号／空白差异而被旧版误拒时，可在兼容旧代码的隔离副本中，将已保存完整回答的该字段还原为实际连续原文，再全量验证短编号、稳定 ID、去重图和标签；只有全部通过才保存 editor 阶段。先重建原请求散列证明候选顺序与回答来源，再刷新远端模型运行和最新账本；本地已有 manifest 的恢复路径会保留本地记录，不能把重复 restore 当成已合并最新 attempts，应用新的空隔离 state 或显式核对。保留原 editor 已耗账本，不使用截断回答，后续 writer 继续按原剩余额度。针对已耗尽模型额度、但可从原回复确定性组装合格摘要的本期候选，应保留冻结输入、卡片和旧账本，用相容旧代码完整验证，再在取得明确授权后走既有发布流程。若同时授权补发与通用代码上线，先核验并发布旧规则候选，再推通用修复；如果远端生成规则已经变化，停止并显式处理新修订迁移，不清账本、不强行跳过发布器的规则变更保护。

周报从北京 05:00 切到完整美东自然周时，同一期号的 cutoff 会变化，旧归档不能当作新窗口已完成；旧 r1 的规则和账本也不能强制复用。正式切换须明确处理过渡窗口：例如 2026-11-02 新窗口比已刊周报多出北京 05:00 至 13:00 的 8 小时，若要补齐必须补采并用明确新修订生成；若保留旧刊，应记录这段缺口，不能默认下一期自然周会自动包含。页面展示旧刊的真实 window，不改其标签伪装成新口径。

## 重复、错序和迟刊的事故回放

先按读者可观察的不变量复现：同一事实只占一个卡位、已核实硬数据保留、独立统计期或不同版本不吞并、最新已验证房贷利率优先、未达质量的旧稿不强行回填。来源不足是内容覆盖问题；模型拒绝、时钟、网络和交付另行定责。不要将补刊或 r2 等同于 Git 回滚。

`node --test scripts/test/incident-replay.test.mjs scripts/test/release-strategy.test.mjs scripts/test/public-asset-tags.test.mjs` 使用真实已刊必要证据摘录、固定时钟和假模型回放 FOMC、PCE、MND、MBA 的生产路径，再核对事件和观测唯一归属、首条及冻结数据。每个新增识别器必须增加同形反例（不同主体、统计期、口径、来源、修订、预测或发布时间）。未知身份不是重复证据；宁可明确保留，不自动删除独立信息。

客户端修改用 `node scripts/sync-public-assets.mjs` 计算内容键；脚本不改期刊正文。仍按原交付流程验证 latest、日期归档、日期索引、首页内嵌内容，同时阅读实际首页并检查版本化资源。尽量把事故修复与 SEO、动画、内容美化分开验收；不改变冻结规则指纹的历史版，不为凑满卡位透支模型预算。上线后至少观察连续两期，记录是否按时可读、是否新鲜、是否有实证重复以及覆盖降级原因。
