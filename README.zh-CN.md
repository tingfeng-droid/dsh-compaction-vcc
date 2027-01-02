# dsh-compaction-vcc

## 许可与来源

本项目是 [TsFreddie/dsh-compaction-instant](https://github.com/TsFreddie/dsh-compaction-instant) 的分支（上游已归档）。自 **2.0.0** 起采用分开的混合许可（完整文本见 [LICENSE](./LICENSE)）：上游作品与第三方贡献继续按 **MIT** 授权；本分支新增和修改的部分采用 **MITNA-1.0（MIT + NO ANTHROPIC）**，属于「源码可用」而非 OSI 认可的开源协议。感谢上游作者提出的「对话编译」设计与底层思路（亦受 [lllyasviel/VCC](https://github.com/lllyasviel/VCC) 启发）。

<p align="center"><strong>简体中文</strong> · <a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/blob/main/README.md">English</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-compaction-vcc"><img alt="npm 版本" src="https://img.shields.io/npm/v/dsh-compaction-vcc?label=npm" /></a>
  <a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/releases"><img alt="GitHub 发布" src="https://img.shields.io/github/v/release/tingfeng-droid/dsh-compaction-vcc" /></a>
  <a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/blob/main/LICENSE"><img alt="许可证" src="https://img.shields.io/badge/License-MIT%20%2B%20MITNA--1.0-red.svg" /></a>
</p>

<p align="center"><strong>不调模型、不改写原文的 DSH 压缩引擎。</strong></p>
<p align="center">毫秒级把旧对话整理成原文与页码，装上自动接管内置模式，升级宿主无需重抄配置。</p>

## 核心卖点

| 你关心的点 | vcc 给你什么 |
|---|---|
| **上下文压缩会不会把事实写歪？** | **只搬原文，不改写一个字**。模型看到的要么是你或它的原话，要么是一个写着「去几号事件找原文」的指针，没有第三种被模型转述过的文字 |
| **压缩一次要等多慢、花多少钱？** | **不调模型、不花摘要 token**。实测 100 万 token 历史 **153 ms（中文）/ 84 ms（英文）** 编译完，不用等模型写长篇总结 |
| **省下来的内容还能找回来吗？** | **逐字找回**。被收进日志的原话一条不丢，模型用 `search` / `recall` 按原样调回；长代码、一整行大 JSON 深处的内容也能定位到 |
| **装起来麻烦吗？** | **装上重启即用**。自动接管内置模式里的压缩引擎，不用去手改模式配置 |
| **以后升级 DSH 要重新配置吗？** | **不用**。vcc 每次启动直接拿宿主当次版本最新的模式清单来换压缩项，官方以后在模式里加工具、改提示词都自动跟随 |
| **不想用了好退吗？** | **随时一键退回**。禁用或卸载 vcc、正常重启 DSH，就恢复官方压缩；vcc 从不修改磁盘上的官方配置 |

## 为什么需要 dsh-compaction-vcc

上下文快满时，官方压缩会让模型把历史对话总结一遍。**总结是模型凭印象重写的文字**：记不清的细节会被补成听起来合理的说法，某个数字、限制条件或小前提可能悄悄变了——而模型接下来会把这份总结当成事实继续干活。这一步还要多花一次模型调用，长对话冷缓存时尤其慢、尤其贵。

vcc 把「总结」换成「整理」：

- **只有原文和页码**：检查点里的正文逐字来自会话日志；省略的地方只放 `(seq N)` / `(result N)` 指针，绝不夹带模型转述。
- **不调模型，毫秒级完成**：不联网、不占模型队列。本机实测 **100 万 token 历史 → 约 153 ms（中文）/ 84 ms（英文）**（3 次取最优）。
- **原话随时找得回来**：被移出当前上下文的内容完整留在只增不改的会话日志里，用自带的 `recall` 和 `search` 按原文调回。
- **装上自动接管内置模式**：不需要把二三十行模式插件清单抄进自己的配置文件；以后升级 DSH，官方在模式里增删工具也会自动保留。
- **出问题不卡会话**：接管逻辑只改内存里的一份登记清单、不写磁盘配置；遇到不认识或已关闭的结构只记日志、保持原样。禁用或卸载 vcc 并重启即恢复官方压缩。

> **接口完全对齐官方引擎**：vcc 是 `@deepseek-ai/dsh-compaction-basic` 的直接替代，共用同一套事件、`ctx.tokenMeter` 计费统计和报错语义，原本的 `/compact` 命令照常使用。

## 快速开始

支持 DSH `>=0.2.2-rc.1 <0.5.0-0`（含 0.3.x、0.4.x 预发布版本）。标准模式、PTC 等内置模式（凡是用官方压缩引擎的模式）均支持自动接管。

1. **安装插件**：在 DSH 的 **插件 → 添加插件** 中输入 `dsh-compaction-vcc` 安装并启用；或在对应 profile 下执行：
   ```bash
   dsh plugin --profile web add dsh-compaction-vcc
   ```
   桌面端把 `web` 换成你的 profile 名（例如 `desktop`）。
2. **正常重启一次 DSH**，让插件加载完成。
3. **验证一下**：随便聊几句后发一次 `/compact`，应该在**一秒内**完成、没有模型写摘要的等待过程。模型想找早先被收起来的原文时，会自己调用 `search` 和 `recall`（你也可以手动发 `/recall 关键词`）。
4. **想回到官方压缩**：在插件列表禁用或卸载 `dsh-compaction-vcc`，再正常重启一次 DSH 即可，不用还原任何配置文件。

### 怎么确认压缩走的是 vcc？

最直观的是速度和内容：vcc 毫秒级出结果，且 `/compact` 生成的检查点是逐字原文和 `(seq N)` 指针；官方引擎会等待模型输出一段通顺的摘要。

如果你会读会话事件日志，硬判据是 `compaction/summary` 事件里的 `provider` 字段：

- `provider = dsh-compaction-vcc`（`model = vcc-compiler`）→ ✅ vcc 在跑
- `provider` 是某个聊天模型、`llmStreamCall: true` → ❌ 该模式仍在走官方模型摘要

> **提示**：如果某个模式在启动时已经被别的压缩插件接走了引擎（或行上带了 `disabled: true`），vcc 不会抢它的位置。引擎自带的启动自检（`warnOnPresetTakeover`，默认开启）会检查仍然在使用官方压缩引擎的预设，并在宿主日志里打印一次提醒，告诉你是哪几个模式没接管。

## 压缩出来长什么样

一段包含提问、回答和工具调用的历史，整理后长这样：

```text
[user]
please fix the bug
[assistant]
on it
* read "a.js" (seq 2 -> result 3)
[user]
next question
```

- **工具调用只占一行**：常用工具（读、写、搜、跑命令等）显示关键参数；其余工具只显示名字，例如 `* job_kill (seq 9 -> result 10)`。
- **工具结果不占正文位置**：用 `-> result N` 指回结果所在的事件，模型想看输出时用 `recall(type:"result", id:"N")` 一步取回。
- **长消息按预算截断并留页码**：过长的发言按预算截断，末尾标注 `...(truncated from seq N)` 指明完整内容在哪。
- **正在聊的内容不会被收走**：`retainTurns`（默认保留最近 1 个完整回合）和 `retainTokens`（尾部保留硬上限，默认 `20480`）保证当前工作现场留在上下文里，只有更早的部分进检查点。

## 把原文找回来：`recall` 和 `search`

vcc 随包附带三个入口，专门负责**当前这一个会话**内的回读。它们只读会话日志，也可以单独挂在别的压缩引擎旁边使用：

| 入口 | 给谁用 | 作用 |
|---|---|---|
| `recall` **工具** | 模型 | 按引用恢复原文：`type:"seq"` 配 `(seq N)` / `(seqs A-B)`，`type:"result"` 配 `result N`，或 `type:"checkpoint"` 配检查点序号 |
| `search` **工具** | 模型 | 按关键词或正则搜索整个持久会话日志（含已被压缩掉的内容），返回带 `(seq N)` 指针的匹配事件 |
| `/recall` **命令** | 你 | `/recall 关键词或正则` 把搜到的原文和指针直接写进会话，下一轮模型就能看到 |

单次 `recall` 默认最多返回约 **16000** token（`maxRecallTokens`），`search` 单页默认最多展示 **50** 条命中（`maxSearchHits`）。

### 超长一行与深层内容怎么读？

如果一行有几十万字符（比如压缩后的 JS、长 base64、整行大 JSON），只靠「从头截断」永远读不到后面的内容。vcc 用这些功能补齐这条路：

- **`search` 长行窗口**：匹配的单行超过 **800** 字符时，只截取命中位置附近的一小段显示，并标注 `… [chars A-B of L]`，不再把开头一大段无关内容塞满预算。
- **`recall` 用 `query` / `offset` 定位与翻页**：给 `recall` 传一个 **1–500 字符的字面子串 `query`**（不当正则解析、大小写不敏感），或传非负字符位置 **`offset`**，就会返回附近的窗口并附上一行 `[window: ... next offset=B]` 回执。每次翻页窗口宽约 **4800 字符**，把上页返回的 `next offset` 传回去就能接着往后读。不传 `query`/`offset` 时，输出与旧版逐字节一致。
- **`search` 游标翻页**：命中条数超过单页上限时，把上一次返回里给出的 `afterSeq` 传给下一次 `search`（必要时连同固定上限 `throughSeq` 一起传），就能按序号继续往后取剩下的命中；不带分页参数的普通搜索输出保持逐字节不变。
- **`search` 跨行 `allOf` 联合条件**：可选参数 `allOf` 接收 **1–8 个字面子串**（每个 1–500 字符，按小写子串匹配、大小写不敏感，**不是正则**）。传入后，事件必须在某一行匹配 `pattern`，且整个投影正文（允许不同行，包含 `[tool-call name]` 头）同时包含全部 `allOf` 子串才会命中；结果里只展示 `pattern` 命中的行。典型用法是把标签（如 ID 前缀）放在 `pattern`、其余特征放进 `allOf`，一次搜索替代多次 `recall` 验证。翻页时请在 `afterSeq` 基础上重复相同的 `pattern`、`allOf`（以及固定的 `throughSeq`）。不传 `allOf` 时输出与旧版逐字节一致。

### 旧检查点为什么不越套越厚？

连续压缩好几次时，如果把上一轮检查点的「外壳标签 + 使用指南 + 标题 + 正文」整套塞进下一轮，包装层会越叠越厚。

**vcc 默认只剥包装，不动正文**：去掉内层重复的 `<compacted-checkpoint>` 标签、重复的 `RECALL` 使用指南和过时的统计标题/页脚，**旧检查点的正文条目逐字保留**——早先的决定依然留在模型眼前。剥壳只针对格式严格吻合的 vcc 自有外壳，格式不符就原样保留；你在对话里引用这些标签或指南原句也不会被误删。

如果你更愿意「少留点常驻文字、需要时多查两次工具」，可以开启 `elidePriorCheckpoints: true`（**默认 `false`**）：把压缩范围内旧检查点的正文换成一行 `[checkpoint N]` 召回指针。无论开不开，原始日志里的内容都不会被删。

## 和其他插件怎么配合

压缩只解决「当前会话不被摘要改写」。如果你还希望**规则与记忆不被改写**、或者**换个会话还能找回历史原话**，可以按需搭配下面两个独立插件（各自单装也能正常工作）：

| 插件 | 管哪一段 | 一句话说明 |
|---|---|---|
| **`dsh-compaction-vcc`**（本项目） | 当前会话的压缩与回读 | 压缩不调模型、不改写原文，省略处留 `(seq N)` 指针，用 `recall` 调回 |
| [**听风 `dsh-tingfeng`**](https://github.com/tingfeng-droid/dsh-tingfeng) | 长期记忆与规则 | 每轮注入运行时记忆和项目档案，写入记忆时逐字落库、不经模型改写 |
| [**原迹 `dsh-yuanji`**](https://github.com/tingfeng-droid/dsh-yuanji) | 跨会话历史对话检索 | 按中文关键词/标识符搜以前所有会话的原话，重启不丢索引，凭据自动打码 |

关于规则重发：听风会在对话需要时把规则和运行时记忆以原文形式提供。vcc 另保留一个兼容开关 `elideCheckpointInjectedBodies`（**默认 `false`**），用于把带有特定注入标记的旧快照副本换成指针。该开关默认关闭；**只有在你明确了解注入块来源标记并已实测配对版本时才建议开启**，普通用户保持默认即可。

## 配置：参数在哪改、怎么生效

### 自动接管模式下在哪改引擎参数？

自动接管时，引擎参数来自下面三层（针对它们各自覆盖的字段，优先级从低到高排列）：

1. **引擎内置默认值（兜底）**：比如 `thresholdRatio` 内置默认是 `0.5`（完整默认见下方表格）。
2. **接管行 `config.engineConfig`（覆盖内置默认值，推荐给预设实例统一调参的地方）**：预设里被换上的 vcc 行默认拿到的是空配置 `{}`。如果你想让它带上自定义参数（比如 `thresholdRatio: 0.7`），写在 profile `cordis.patch.yml` 里**接管行**的 `config.engineConfig` 下：
   ```yaml
   - id: compaction-vcc-preset-takeover
     name: dsh-compaction-vcc/preset-takeover
     config:
       engineConfig:
         thresholdRatio: 0.7
         checkpointCap: 393216
         retainTokens: 20480
   ```
   注意 `config` 在补丁里是整块替换的，改的时候把 `engineConfig` 里想保留的键一起写全。
3. **`settings.yaml` 的 `compaction-vcc` 命名空间（对 5 个常用字段覆盖优先级最高）**：在支持 `settings.register()` 的宿主（0.3+ 标准桌面/web profile）上，引擎会读取用户设置命名空间 `compaction-vcc`。它只包含 `auto`、`thresholdRatio`、`retainTurns`、`retainTokens`、`checkpointCap` 这 5 个字段；如果你在 `settings.yaml` 里写过这几个键，**它们的值会盖过 `engineConfig` 里的同名项**。其余参数仍读 `engineConfig`。本插件**没有图形设置卡片**，不要指望设置界面有开关按钮。

> **另外两点别踩坑**：① 官方 `compaction-basic` 旧行上的 `config`（如 `headroomTokens`）属于官方引擎，vcc 有意不复制，避免参数校验报错。② `cordis.patch.yml` 里 `compaction-vcc` 那一行的 `config` 只作用于宿主层的兜底实例，**不会影响预设里被自动接管的 vcc 实例**。

### 引擎全部配置项

以下所有字段都可选；「默认」指不写任何配置时的内置默认值。

| 键 | 默认 | 含义 |
|---|---|---|
| `thresholdRatio` | `0.5` | 上下文占到模型窗口多大比例时自动触发压缩 |
| `retainTurns` | `1` | 优先保留的完整回合数（自动压缩与手动 `/compact` 均适用；受 `retainTokens` 上限约束） |
| `retainTokens` | `20480` | 保留尾部的 token **硬上限**：向前补完整回合也不超此上限；最近一回合本身就超过它时只保留装得下的部分 |
| `auto` | `true` | 是否注册自动压缩监听（压力事件 `agent/pre-step` 与溢出恢复 `agent/request-finish`） |
| `checkpointCap` | `393216` | 单份检查点的编译预算（估算 token）；更大的内容会省略到该上限（旧配置里的 `maxTokens` 和 `checkpointScale` 已不起作用） |
| `textTokens` | `8192` | 单条助手文本的预算 |
| `userTextTokens` | `16384` | 单条用户文本的预算 |
| `toolCallTokens` | `128` | 每条工具调用单行的预算（不参与缩放） |
| `toolResultExcerptTokens` | `256` | 仅为兼容旧配置而接受，**不起作用**——工具结果本来就不占正文条目 |
| `includeReasoning` | `false` | 是否在检查点里保留模型的推理/思考过程 |
| `stripNoiseXml` | `true` | 去掉用户文本里常见的环境/提示包装（`noisePatterns` 默认含 `<ide_opened_file>`、`<ide_selection>`、`<system-reminder>`、`<command-message>`、`<task-notification>`） |
| `noisePatterns` | 内置规则 | 噪音标签的正则来源（按 `gs` 标志匹配） |
| `elidePriorCheckpoints` | `false` | 开启后把范围内旧检查点正文换成 `[checkpoint N]` 召回指针，换取更小的常驻上下文底数 |
| `elideCheckpointInjectedBodies` | `false` | 开启后把带标记的旧注入正文块换成指针（默认关，见上文说明） |
| `elideSourceKinds` | 空 | 按 `source.kind` 额外省略指定来源的行（默认不额外省略） |
| `toolKeyFields` | 内置映射 | 额外指定「工具名 → 显示在单行里的参数键」 |
| `toolArgTools` | 内置白名单 | 显示关键参数的工具白名单；名单外工具只显示名字 |
| `hideTools` | 空 | 完全不写进检查点的工具名单 |
| `modelPolicies` | 空 | 按 `provider` / `model` 单独覆盖 `thresholdRatio`、`retainTurns`、`retainTokens` |
| `compactionRetries` / `maxOverflowRetries` | `1` / `1` | 编译重试与上下文超窗重试次数，语义与官方引擎一致 |
| `summarizationProvider` / `summarizationModel` | — | 仅为兼容官方配置而接受，**不起作用**——vcc 从不调用模型 |
| `warnOnPresetTakeover` | `true` | 启动后自检预设接管情况，发现仍有预设使用官方压缩引擎时打印一次提醒日志 |
| `debug` / `debugLogPath` | `false` | 开启后把编译诊断日志写入指定文件 |

`recall` 工具（`tool-recall` 行）、`search` 工具与 `/recall` 命令（`command-recall` 行）支持自己的配置 `maxRecallTokens`（默认 `16000`）和 `maxSearchHits`（默认 `50`）。`search` 工具的翻页参数 `afterSeq`（不含）和 `throughSeq`（含）由模型在调用工具时按需传入，无需写进配置。

> **配置空数组的小坑**：宿主对插件配置的 schema 规范化可能会给没填的数组键补空数组 `[]`。vcc 把空数组当作「未设置」并回退到内置默认——所以**不要用 `toolArgTools: []` 来试图关掉参数显示**，空数组代表使用默认白名单。

<details>
<summary><strong>技术细节：容量裁剪顺序、分词与宿主机制</strong></summary>

- **两道保险与省略顺序**：单条预算按 token 数和「预算 × 4」字符数双重限制，防止超长连续字符串绕开预算。工具调用永远只占一行、不缩放；整份检查点超 `checkpointCap` 时，先删最旧的工具行（标为 `[N tool/result entries elided: seqs a-b]`），再删其余最旧条目（`[N earlier entries elided: seqs a-b]`），对话比工具行更不容易被挤掉。省略区间取被丢弃条目的最小–最大序号。
- **token 估算**：编译器使用字符类别估算——连续英文字母或连续数字算 1 个 token，标点按个算、空格不计、其他字符按 1 个算（中文每字 1 个 token，emoji 按 2 个 UTF-16 单元）。截断全部落在字符边界上，不会把 emoji 从中间切开。宿主用来判断「压缩后有没有变小」和 `/compact` 报告用的是另一套字符估算，两者独立并存。
- **自动接管实现原理**：bundle 的 `cordis.patch.yml` 除了禁用宿主层 `compaction-basic`、插入宿主层引擎、`tool-recall`、`command-recall`，还会插入一行 `compaction-vcc-preset-takeover`（`src/preset-takeover.js`，公开导出名 `dsh-compaction-vcc/preset-takeover`）。它注入 `agentPresets`，在插件加载时包装 `agentPresets.register`：每个预设声明交给注册表前，原地遍历插件树，把名字为 `@deepseek-ai/dsh-compaction-basic`（或子路径）、且 `disabled !== true` 的行原地改为 `dsh-compaction-vcc` 并设置 `config = engineConfig ?? {}`；行 `id`、分组、隔离域与其他兄弟行全部不动。整个过程幂等，不写文件；包装函数内部任何异常都被捕获并最多告警一次，原始 `register` 照常执行。卸载该插件时会还原 `register` 原方法（但已登记的预设修订需重启 DSH 才会按官方清单重新构建）。

</details>

## 实测压缩率（真实会话）

数据来自本项目的真实开发会话日志，编译时**一条条目都不删**（只做单条截断和工具行单行化），百分比是相对原文 token 的保留比例：

| 负载 | 原文 tokens | 编译后 | 保留 | 压缩 |
|---|---|---|---|---|
| 工具密集会话全量（3,181 节点：1,438 个工具调用 + 1,540 个工具结果） | 2,523,012 | 226,205 | **9.0%** | 91.0% |
| 另一个会话全量（864 节点） | 685,088 | 62,705 | **9.2%** | 90.8% |
| 同一工具密集会话最近 800 条消息 | 625,927 | 45,031 | **7.2%** | 92.8% |
| 纯文本对照（去掉全部工具行） | 160,963 | 109,945 | **68.3%** | 31.7% |

压缩主要来自工具结果不占条目、工具调用单行化和思考过程不保留；纯对话文本保留了 68.3%。

## 与官方引擎相比，什么时候选谁

**选 vcc 的理由**：压缩零模型开销（不花摘要 token、不排队等推理）、毫秒级完成；事实、路径、变量名、报错行一字不差；同样的输入永远得到同样的检查点；完全可预期的行为。

**权衡要知道**：对纯叙述、长段落聊天为主的历史，原文截断的信息密度不如模型总结（它把长句截短，而不是提炼合并成几句观点）。vcc 靠保留最近原文尾部 + `(seq N)` 指针随用随取来补偿，但会多花几次检索调用。

## 开发

```bash
npm test        # node --test（编译器、搜索/翻页、recall、预设接管等全部单元与集成测试）
npm run check   # 对 src 下入口文件做语法检查
```

## 许可证

**自 2.0.0 起采用分开的混合许可。** 本项目是 [TsFreddie/dsh-compaction-instant](https://github.com/TsFreddie/dsh-compaction-instant) 的 fork，按内容分两部分，完整文本见 [`LICENSE`](LICENSE)：

- **第一部分——上游作品与第三方贡献：仍按 MIT 许可证。** 源自原项目的一切（以及并入本 fork 的第三方修复，比如 jwitmann 的 PR #3）继续按 MIT 授权，版权归原作者与贡献者，原 MIT 版权声明保留在 `LICENSE` 里。
- **第二部分——本 fork 新增和修改的部分：MITNA-1.0（MIT + NO ANTHROPIC）。** 只有为本项目新增或改动的部分按此协议，上游原有部分不在其中。它是 [MITNC-1.0](https://github.com/the-shop/mitnc) 的定制修改版，SPDX 自定义标识为 `LicenseRef-MITNA-1.0`。**不是 OSI 认可的开源协议**，属于"源码可用"，也不构成法律意见。

MITNA-1.0 的要点：对没有被排除的人，授权和 MIT 一样宽（免费使用、复制、修改、合并、发布、转授权、出售）。**被排除、不获任何授权的人**包括 Anthropic 公司及其关联方、替他们办事的人，以及他们拥有或控制的爬虫、训练/评测管线、模型、产品和服务（Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot、anthropic-ai 及其后续版本）。**此外，任何人只要用 Claude、Claude Code 或其他 Anthropic 模型、产品或服务（含经第三方平台、接口或代理把作品转给这些模型）来处理本协议覆盖的作品，当时也被排除**——哪怕是为自己做事、个人学习、业余爱好或研究，也不因"只是个人使用"而获许可；换用非 Anthropic 的工具不受影响。副本必须保留声明；改过的版本、转手的版本以及衍生的权重、数据集、基准必须继续带上这条排除条款；不得明知故犯地把作品交给被排除的人或工具。违约自动终止授权；非故意违约收到书面通知后 30 天内改正可恢复。软件按原样提供，不担保可用，作者不承担使用造成的损失。

## 版本历史

| 版本 | 状态 | 说明 |
|---|---|---|
| **2.3.0** | ✅ 当前 | **自动接管官方预设的压缩引擎：装好即可替换 `@deepseek-ai/dsh-compaction-basic`，不再手抄任何预设清单，宿主升级也不失效。** 新增 `dsh-compaction-vcc/preset-takeover` 公开子路径（随 bundle 插入宿主层的一行）：包装 `agentPresets.register`，在每个预设登记时只把清单里的官方压缩行（`id: compaction-basic`）替换为本引擎，行 `id`、分组与其余行原样保留；幂等，失败只告警不抛错。插件行配置 `engineConfig` 可给换上去的引擎带默认配置（`thresholdRatio`、`checkpointCap`、`retainTokens`、`elideCheckpointInjectedBodies`）。已在 0.4.1-alpha.1 真机验证：四个官方预设全部自动接管，手动压缩产物 `provider=dsh-compaction-vcc`、`model=vcc-compiler`。 |
| **2.2.0** | 被 2.3.0 取代 | **合入社区 PR #10 与 #9，并把 `recall` 的 `query`/`offset` 翻查窗口（`SEEK_WINDOW_CHARS`）从 720 字符加宽到 4800 字符。** ① 容量裁剪时的省略标记改为取被丢弃条目的最小–最大序号（`seqRangeOf`），修复跨原地替换 checkpoint 边界时区间倒挂（如 `seqs 100-21`，`recall` 会报错）或漏掉区间内已丢弃序号的问题；正常递增区间输出不变（PR #10）。② `search` 新增可选固定窗口游标翻页：`afterSeq`（不含）/`throughSeq`（含），不传时输出与旧版逐字节一致；每页末段回执给出 `next afterSeq=N` 或 `no next afterSeq`，固定 `throughSeq` 可防止翻页中途新追加事件把游程无限延长（PR #9）。③ 翻查窗口 720 → 4800 字符，长消息按 offset 翻页次数大幅减少。测试 255 → 275 全过、`npm run check` 通过。 |
| **2.1.0** | 被 2.2.0 取代 | **默认剥离先前 checkpoint 的重复外壳（正文逐字不动），新增可选 `elidePriorCheckpoints`（默认 `false`），并合入社区 PR #4、#5、#6、#8。** ① 压缩区间里由本引擎生成的先前 checkpoint 只剥掉重复的外层 `<compacted-checkpoint>` 包装、里层 `RECALL_GUIDE` 说明书和过时的 `intro`/`header`/页脚样板行；所有正文条目逐字保留、不再层层嵌套。只切经验证的本引擎固定外壳结构——对话正文里引用的标签或指南原句绝不会被删，非本引擎标准格式的 checkpoint 原样保留。Cordis 专属开关 `elidePriorCheckpoints`（默认 `false`）显式打开时才把旧总结正文整份换成一行 `marker` 类型的 recall 指针（写明 `recall(type:"checkpoint", id:"seq N")` 及 `query`/`offset` 定位提示）。② 合入的社区修复：1-based/跳号日志下 `searchSession` 漏搜修复、`recall` 引用加固（`result` 接受 `seq N`、安全整数校验、容忍缺失 `event.data`）与 OSC 转义清理（#4）；重复噪音块正则补全局标志且不改动冻结正则对象、记忆截断加 `[system]` 行边界保护、畸形消息 content 防崩（#5）；英文 README 过时默认值修正（#6）；超长单行搜索命中窗口化展示与 `recall` 的 `query`/`offset` 定位翻页（#8）。测试 228 → 255 全过、`npm run check` 通过；已在真实 desktop profile 多轮 `/compact` 实测：旧正文 392/392 个段落逐字保留，嵌套标签/标题/说明书层数保持为 1。 |
| **2.0.1** | 被 2.1.0 取代 | **适配宿主 0.4.0-alpha.1，基于 2.0.0 发布版；许可不变（仍为 MIT + MITNA-1.0 分开许可，`SEE LICENSE IN LICENSE`）。** DSH 0.4 删除了 `agent/request-error`，改为每次请求尝试结束都派发 `agent/request-finish`；`reason.kind` 为 `'error'`/`'aborted'` 时带 `reason.failure`，而 `'stop'`/`'tool-calls'`/`'max-tokens'` 等其它 kind 没有 failure。`src/index.js` 的溢出恢复监听器从 `agent/request-error` 迁到 `agent/request-finish`，只在 `reason.kind` 为 `'error'` 或 `'aborted'`、`reason.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE` 且信号未取消时走原逻辑；其余情况一律 `next()`。路由目标、`maxOverflowRetries` 预算、`replaceGeneration` 比较、持久进展后的重试与告警、返回 `{ kind: "retry" }` 均保持不变（默认仍只重试一次超窗）；没有新增 max-tokens 截断重试。`engines.dsh` 与 9 个 `@deepseek-ai/dsh-*` peer 范围从 `<0.4.0-0` 放宽到 `<0.5.0-0`，下界 `>=0.2.2-rc.1` 与 `@deepseek-ai/cordis` `^4.0.1` 不变。 |
| **2.0.0** | ✅ 可用 | **只换许可的版本，运行代码没有改动。** 改为分开的混合许可：上游作品与第三方贡献继续按 MIT（第一部分）；本 fork 新增和修改的部分改用 **MITNA-1.0（MIT + NO ANTHROPIC）**（第二部分）。后者是 MITNC-1.0 的定制修改版，额外排除任何用 Claude、Claude Code 或其他 Anthropic 模型、产品、服务处理被覆盖作品的人，包括其个人使用。`package.json` 的 `license` 改为 `SEE LICENSE IN LICENSE`，中英文 README 补上许可证章节。由于安装器和打包工具是从包清单读取许可，虽然代码与 1.0.2 一字不差，主版本号仍升一档。 |
| **1.0.2** | 被 2.0.0 取代 | **由 [jwitmann](https://github.com/jwitmann)（MIT）修复，合并自 PR #3，维护者补了后续加固。** ① 最后一道超限截取改为从最新条目的「无长度预算的过滤后投影」（同一套 `compileNodes` 流程，只放开分块预算）重建头+尾，`includeReasoning` / `hideTools` / `stripNoiseXml` / `elideSourceKinds` / `elideCheckpointInjectedBodies` 照常生效；上限 40 的复现用例实际用量正好 40、末尾问句完整，测试断言不再给任何余量。② `recall(type:"seq")` 在展开前按算术把一次请求的序号总宽度限在 6,000 个（`MAX_RECALL_TOTAL`），单段 1,000 的上限不变；两处对应类型声明已补齐。维护者后续：头部+尾部保护改为在**所有**把最新正文条目截短的场景生效（包括重新按比例缩放后总量已经达标、从未进入超限分支的档位），且严格受该条目原预算约束、只取过滤后的投影；截断函数按 UTF-16 代理对成对切分，不会再从表情符号中间切开。测试 171 → 185。 |
| **1.0.1** | 被 1.0.2 取代 | **首个稳定版；故意不再假装一个包通吃两代宿主。** 宿主 0.3.0-rc.1 与 0.2.x 不兼容——引擎被搬进了各个 agent preset，而 preset 行按安装目录解析、不看 profile——所以这个包不再声称一份代码同时服务两代。版本号跳到 1.0.1，代码与 0.7.5 相同。0.3.0 下的装法是[快速开始](#快速开始)里写的 preset 覆盖；下面那套别名装法描述的仍是 0.2.x。`engines.dsh` 保持 `>=0.2.2-rc.1 <0.4.0-0`，旧宿主照样能装。 |
| **0.7.5** | 被 1.0.1 取代 | **适配宿主 0.3.0-rc.1。** 三处改动，每条都对着下载下来的 0.3.0 官方包核对过，不是推的。① 两个 recall/search 工具补上 `host: "independent"`：0.3.0 新增 `ToolDefinition.host`，**不写**等于「只能在本机跑」，带主机目标的调用会在策略之前被拒成 `HOST_UNSUPPORTED`；0.2.x 压根没有这个字段，所以以前不需要。② `engines.dsh` 从 `^0.2.2-rc.1`（到 0.2.2 为止，**不含 0.3.0**，宿主会把范围不匹配的 bundle 静默跳过）放宽到 `>=0.2.2-rc.1 <0.4.0-0`，peer 范围同步。门禁用的是 `semver.satisfies(运行时, 范围, { includePrerelease: true })`，这个范围收 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0，拒 0.4.x。③ 修 Windows 下的「重复装机」自检：它原先用 `new URL(url).pathname` 取自身目录，Windows 上得到 `/C:/…`，拼出来是 `C:\C:\…`，所以这份自检**在本机一次都没真正跑过**——有旧副本并存也会报「健康」。改用 `fileURLToPath`。测试 164 → 171，且**两代宿主都过**（仓库内 0.2.2-rc.x + 一份扁平 0.3.0-rc.1 树）：各 171/171。测试不再直接调 `Session.create`——0.3.0 把构造器搬到 `@deepseek-ai/dsh-session-store` 的 `Session.fromData(...)`——改由 `test/helpers/session.js` 探测当前宿主有哪一个。 |
| 0.7.4 | — | 仅文档与元数据。README 首屏改成先讲痛点、维护者声明下沉；`package.json` 描述改为说明它做什么，不再自称兼容补丁；`keywords` 补 `dsh-plugin` / `recall`；没有口径的「毫秒级」换成实测数字（100 万 token → 153 ms 中文 / 84 ms 英文，3 次取最优）。无代码改动。 |
| 0.7.3 | — | **修「块边界被撑大，把真实对话一起抹掉」。** `elideCheckpointInjectedBodies` 找记忆块范围时，只用「闭标签 + joiner」往后推进。一旦某个 `<runtime-memory-file>` 块被截断（`...(truncated from seq N)`）而丢了闭标签，它就会一路吃到**下一个块**的闭标签，把夹在中间的真实对话当成注入体抹成指针。办公机实测：一次压缩抹掉 56,485 字符，其中约 4,000 是真实对话（占 7%）。修法是在吃块前先查块内有没有**行首角色头**（`[user]` / `[assistant]` / `[tool]`）——那是本编译器自己的输出格式，记忆块内部不会出现；一旦出现就说明已走出该块，就地截断。方向保守：宁可少抹，也不能把原话抹掉。新增 1 条防回归测试（回退修复会失败）。测试 163→164。 |
| **0.7.2** | ✅ 可用 | **纠 0.7.1 的错误结论 + 修自检误报。** ① 0.7.1 的 README 说「两份副本并存就删掉别名」，**这个结论是错的**：别名不是残留，宿主每个预设都声明 `{ id: compaction-basic, name: "@deepseek-ai/dsh-compaction-basic" }`，**预设只认这个名字**。删掉别名后，实测 `compaction/summary` 的 `provider` 从 `dsh-compaction-vcc` 变成一个聊天模型（`llmStreamCall` 字段出现），8.3 万 token 的对话被摘要成 5 千字符。正确做法是**两份都更新到同一版本，别删别名**。README 整节重写。 ② `preset-check` 的 `isEnginePath()` 按**路径字符串**找 `dsh-compaction-vcc`，而别名装法把包放在 `@deepseek-ai/dsh-compaction-basic/` 下，目录名里根本没这串 ⇒ **所有健康的别名装法都被误报成「没接管」**。改为读包清单的 `name` 字段判断。 ③ 原测试 `assert.equal(isVccRow(row, baseUrl), false, "basic does not resolve to vcc")` **把 bug 写成了预期结果**——测试环境没有别名目录，旧的路径判据压根没被执行。改为真造一个别名布局再断言，另补一条「官方真的会走到摘要引擎」的反向用例。测试 162→163。 |
| 0.7.1 | ⚠️ 已被 0.7.2 取代 | **修「两份副本并存导致升级静默不生效」。** 同一台机器上先用过别名装法、后来改用 bundle 装法时，`node_modules/` 下会留下两份同名包（`dsh-compaction-vcc` 与 `@deepseek-ai/dsh-compaction-basic`），**升级只覆盖其中一份**，宿主可能加载旧的，表现为「版本号是新的、行为是旧的」，无任何报错。实证：0.7.0 与 0.4.0 并存，加载的是 0.4.0。新增 `src/shadow-check.js` 启动自检，发现另一份同名包且版本不同就 `warn`（同版本重复不报）。README 增「第二种静默失效」一节。⚠️ **两处错**：清理步骤写「删掉别名」，而别名是预设唯一认得的名字，删了会让压缩整体退回 LLM 摘要；`preset-check` 自检按路径字符串判断，把健康的别名装法误报成「没接管」。**请用 0.7.2。** 测试 157→162。 |
| 0.7.0 | ✅ 可用 | **审计后清理。** 删掉 0.2.0 起就已失灵的 `src/client.js`（621 行 / 28.4 kB 死代码，`dsh.client` 声明既已删除，这个浏览器端就再无入口），包体 83.5 → 79.0 kB。README 里「浏览器设置卡片」那段与 0.2.0「前端已删」自相矛盾，已改为「设置命名空间（无界面）」。版本表补回 0.4.0–0.6.1 的缺档。另：`package.json` 的 `exports["./client"]` 与 `check` 脚本同步摘除。 |
| 0.6.1 | ✅ 可用 | **两处修复，都会让宿主静默失效或冻结。** ① `isCheckpointSource` 认错了宿主的 source 形状：宿主 0.2.x 发的是 `{kind:"compact-checkpoint"}`，代码判的是宿主旧版的 `{kind:"plugin", plugin:"compact"}`，条件**永远不成立** ⇒ 检查点处理分支从未进入，连带 `recall(type:"checkpoint")` 一直取不到检查点（修复前认得 0 个，修复后 5 个）。② `parseSeqSpec` 缺 `Number.isSafeInteger` 上界校验：`recall(type:"seq", id:"9007199254740992")` 会在 `expandSelections` 的 `seq += 1` 循环里**同步死循环**（2^53 上 `+1` 不改变数值），工具永不返回、定时器不触发、宿主必须重启。parser 与 expander 两层都已加防护，顺带拒绝 `seq 0`。另修三处「单个畸形节点炸掉整次编译」：`content` 为 null、数组含 null 块、`content` 非数组，原本都抛 `TypeError` 而整次压缩作废（宿主把错误吞成 warning，症状是「压缩就是不发生」）。测试 137→149。 |
| 0.6.0 | ✅ 可用 | 检查点内注入正文清理（`elideCheckpointInjectedBodies`，默认关）。旧检查点里带着它编译时那份记忆快照与规则块，而每次压缩都会重新注入一遍 —— 那份副本就是纯重复。开启后把它换成一行指针，原文仍在 append-only 日志里可 `recall`。实测 90,877 → 46,290 字符（−44,737）。另加 `elideSourceKinds`（按 source.kind 丢弃注入型行）。 |
| 0.5.0 | ✅ 可用 | 补齐 0.2.2 兼容面：tool-result 的 `toolCallId` 从 `content[0]` 移到 message 层后，`-> result N` 指针的映射预扫描一直没命中（**静默**丢失全部 result 指针，`recall(type:"result")` 因此失效）。同时整理 `session-compat`，两种 session 形状统一走一对访问器。 |
| 0.4.0 | ✅ 可用 | **默认值改为「尽量保留原文」**：`userTextTokens` 1024→**16384**、`textTokens` 512→**8192**、`checkpointCap` 65536→**393216**、`retainTokens` 5120→**20480**。实测（3524 节点 / 269 万 token 真实会话）：50 万 shadowed 区间下对话正文保留率 **22.0% → 98.4%**，80 万区间 98.6%。**关键**：默认值改动同时修好了 preset 隔离场景——preset 的 `compaction-basic` 行本身不写 `config`，因此直接吃到新默认值，不必再改 preset。单条预算按实测最长条目（用户 4745 / 助手 4043 token）留 3.4x / 2x 余量，不再触发单条截断。`checkpointCap` 建议不超过模型上下文窗口的 40%（393216 ≈ 1M 窗口的 39%）。 |
| 0.3.0 | ✅ 可用 | **修「预设场景静默失效」**：宿主挂了 agent preset 时，preset 在自己的 isolate realm 里另有引擎实例，本包插在宿主层的那行进不去，压缩**静默回落到官方 basic**（工具却照常可用）。本版启动后自检 preset 接管情况并打 `warn`，开关 `warnOnPresetTakeover`。补 19 条 preset 场景测试。**引擎行为未变，只是不再静默。** |
| 0.2.1 | ⚠️ 已弃用 | 首次尝试加自检，但**读错了字段名**：`compositionInventory()` 返回的是 `{entryId, moduleName, enabled}`，我按 `{id, name, disabled}` 读，结果**永远判定「健康」**——比不检查更糟，因为它假装检查过。另有四处上下文缺字段时抛 `TypeError` 的路径。请用 0.3.0。 |
| 0.2.0 | ✅ 可用 | **把 `dsh.client` 声明整个删掉。** 那张可选设置卡片会让宿主建一条永远激活不了的前端行，而激活失败会**中止整个 web boot**。这个引擎本来就不需要前端，所以前端没了。 |
| 0.1.9 | ⚠️ 已弃用 | 想靠修正 `dsh.client.inject` 解决激活失败。import 通了，行还是没激活。**bundle 装法起不来。** |
| 0.1.8 | ⚠️ 已弃用 | 去掉了对宿主里不存在的包的 `require`。仍然是坏的。 |
| 0.1.7 | ⚠️ 已弃用 | 第一个清单正确的版本，但 `client.js` 里 `require` 了宿主根本不带的 `@deepseek-ai/dsh-client-runtime`。**bundle 装法起不来。** |
| 0.1.6 | ⚠️ 已弃用 | 真实发布过，但清单是旧的：没有 `engines.dsh`、peer 写 `^0.1.0-rc.6`，宿主会**静默跳过**。 |
| 0.1.5 | ⚠️ 已弃用 | 清单问题同 0.1.6。 |
| 0.0.0-stage | 调试残留 | 排查发布流程时产生的占位，不含代码，没人会装它。 |

上面记录的是**两种完全不同的失效方式**，表现天差地别：

- **清单写错是静默的。** 宿主把插件丢进 `skippedBundles` 然后继续跑，所以它看起来和正常安装一模一样，除非你去确认压缩真的跑了。
- **`dsh.client` 坏掉是响的、但也是致命的。** 只要 `package.json` 声明了 `dsh.client` 且 `platform: "web"`，宿主就**必须**为它建一条前端行，并且这条行**必须**能激活。没有降级路径：激活失败 = 整个 web boot 中止，应用起不来：

  ```
  web boot: 1 entry did not activate
  dsh-compaction-vcc: import failed | loading | pending (waiting for services: ...)
  ```

  而且它**只在 bundle 装法（`dsh plugin add`）下触发**。别名装法从不加载 `dsh.client`，所以那台机器上完全看不到这个毛病——0.1.7 到 0.1.9 就是这么发出去的。

**如果你在 0.2.0 以下的任何版本，请升级。** 三个坏版本已在 npm 上标记弃用。
