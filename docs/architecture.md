# CoNote：DAW 原生 Agent 作曲与教学环境（架构设计 v0.2）

> **定位**：CoNote 不是"再做一个控制 DAW 的 MCP"，也不是剥夺创作掌控权的端到端黑盒生成（如 Suno），而是 **DAW 里的 ADE（Agentic DAW Environment）**——人与 AI 权限对等、细粒度可控的**人机共创与教学环境**。
>
> - **对创作者**：你始终保有音符级、轨级与工程级的完全掌控权。AI 可以写、可以听、可以局部精修，也可以做示范，但绝不越界覆盖你的演奏。
> - **对零基础新手**：哪怕你从未打开过 DAW、完全不懂 AI 术语，也能在几分钟内拥有一个开箱即响的工程，跟着 AI 一边做出真正好听的段落，一边通过音符级讲解逐步成长为 DTM 高手。

### 文档导航

| 文档 | 内容 |
|---|---|
| [interaction-modes.md](./interaction-modes.md) | DAW 交互与行为矩阵（同轨提案 / 并排示范轨 / 原地微调 / 时间轴批注）、4 态零术语检查器与新手成长路径 |
| [pi-ai-audio-plugin.md](./pi-ai-audio-plugin.md) | 内部 Monorepo 插件 `@iki/llm-pi-ai-audio` 工程设计（零 fork PiAI，Codex OAuth + API Key 双轨直听） |
| [llm-strategy.md](./llm-strategy.md) | LLM 与 Token 策略（GPT-6.3 Astra 锚点、三层执行分工、Audio 脱水与成本预算、社区实测规范） |
| [p0-findings.md](./p0-findings.md) | P0 实测记录（AMR 无损往返与位相同音频、140x 离线影子渲染、静音渲染陷阱） |
| [p1-notes.md](./p1-notes.md) | P1 进展记录（`.rpp` 逐字节还原、提案 Take 语义实测、实时桥接与 MCP 56 项测试） |
| [ROADMAP.md](../ROADMAP.md) | 分阶段演进路线与社区可认领工作流 |

---

## 1. 已核实的事实与实证基线

CoNote 坚持 **"Measured, not assumed（以实测为准，不靠猜想）"**。以下是已在本机实测验证或源码核实的事实，直接约束本文档的架构设计：

| 维度 | 已核实结论 | 验证来源 |
|---|---|---|
| 宿主机环境 | REAPER 7.86 arm64（macOS Apple M4）、ReaPack、ReaImGui；ffmpeg、Node >=24（P0 实测于 Node 22.23）。**不依赖** SWS 或 js_ReaScriptAPI | 本机检查 |
| 参照项目 | `ReaAssist`（Lua + ReaImGui + 原生 dylib，生成 Lua 执行，**无听觉，不做创作**）；`composers-assistant-REAPER`（Python 神经网络做 MIDI 补全，**无对话与推理**） | REAPER Scripts 源码 |
| AMR 无损往返 | 16 小节 / 3 轨 / 249 音符 / 43 控制器实现**逐字节往返**；仅凭 AMR 文本重建的 `.rpp` 渲染出**位相同（bit-identical）**音频（哈希 `841a31d4c3e88242`）；体积约为 MIDI 的 83% | `npm run p0:amr:audio`、[p0-findings.md](./p0-findings.md) |
| 离线影子渲染 | `REAPER -newinst -nosplash -renderproject` 在 macOS **无弹窗**、退出码 0、双实例并发安全且输出逐位相同；固定启动成本 ~1.1s，边际成本 **~14ms/小节（约 140x 实时）**。待验风险：Pace / Kontakt 等强授权插件 | `npm run p0:render:shadow`、[p0-findings.md](./p0-findings.md) |
| 静音渲染陷阱 | 缺少乐器插件时 REAPER 仍返回退出码 0 并写出静音文件（且扫描失败路径耗时 8.9s vs 正常 1.26s）。已通过 `measureAudio()`（`ffmpeg volumedetect`）在工具层拦截静音 | `packages/bridge`、[p0-findings.md](./p0-findings.md) |
| 提案 Take 语义 | REAPER 默认播放 item 上的**最后一个** take，`TAKE SEL` 非必要条件。追加新 take 即可立刻试听提案且保留原演奏 | `npm run p1:takes`、[p1-notes.md](./p1-notes.md) |
| `.rpp` 与实时桥接 | `packages/rpp` 在 6 个真实录音工程上实现逐字节还原；`CoNote_Bridge.lua` + `packages/bridge` + `packages/mcp`（7 个粗粒度工具）已跑通，**`npm test` 56 项全绿** | [p1-notes.md](./p1-notes.md) |
| 模型音频接入 | 模型 `input_audio` 仅接受 `wav / mp3 / m4a / webm / ogg / pcm`，**不接受 FLAC**。PiAI（`@earendil-works/pi-ai`）原生 `openai-responses` 与 `openai-codex-responses` 均提供 `options.onPayload` 钩子，可在**不 fork PiAI**的前提下通过内部插件接入原生音频。实网探针 `p0:listen` / `p0:listen:codex` 已就绪，因维护者暂未订阅 GPT/Codex，等待社区实测 | 源码核实、[pi-ai-audio-plugin.md](./pi-ai-audio-plugin.md) |

### 来自真实扒谱评测的架构启示

在 7 首风格各异曲目上的 GPT-6.3-Astra 原生音频扒谱实测（覆盖极简复杂律动 *Modul 48*、高混响电吉他 *碎星如钻*、多声部数学摇滚 *脉*、复杂合奏 *Prelude For All Seekers*、后摇 *last-exit* 等）暴露出四条直接塑造 CoNote 架构的规律：

1. **节奏精度极高 → v1 首秀锚定鼓轨（Drum Track）**：面对极其复杂的极简律动（*Modul 48*），Astra 几乎能一音不差地还原节奏与技法。把鼓轨作为第一个端到端旗舰 Demo，最能放大模型强项、最短路径交付惊艳体验。
2. **RLVR 泛音脑补 → 必须将音符/演奏法与效果器链（FX Chain）解耦**：遇到高混响、Reverse 混响或重度过载时（*碎星如钻*、*Prelude For All Seekers*），模型为了逼近音响效果，倾向把效果器产生的泛音直接写成额外音符。因此 CoNote 的数据模型与工具明确分离**音符/演奏法层**与**效果器链层**，让模型用 FX 参数而不是虚假音符来表达空间与失真。
3. **缺乏可演奏性先验导致多轨合并 → 引入乐器画像与确定性 Playability Linter**：未明确告知“单人可演奏约束”与轨道数量时（*脉*、*平热の街*），模型会把多把吉他合并进同一轨或漏掉循环伴奏声部。CoNote 在写入前引入**乐器/鼓组画像（Instrument/Drum Profiles）**与确定性**可演奏性校验器（Playability Linter）**（例如检查鼓手四肢冲突、吉他同弦并发、音域越界）。
4. **小众配器缺少先验导致整体坍塌 → 注入轨道语义先验 + 确定性乐理变换层**：缺少乐器清单提示时（*last-exit* 的钟琴、小号），模型会把未知乐器的声响错误归入其他轨道。通过轨道画像先验注入，以及将量化、摇摆、人性化、按件过滤等机械变换下沉到 **0 Token 确定性 TS 工具层**，显著降低模型幻觉与推理负担。

---

## 2. 核心抽象：通用控制信号引擎 + 可插拔领域包

CoNote **不绑定任何特定商业 VST**，也不是一个硬编码的“AI 鼓机插件”。Agent 在 DAW 里操作的是四类**通用控制信号（General Control Signals）**，声音本身由用户轨道上加载的**任意虚拟乐器**渲染：

| 控制信号层 | 涵盖内容 | 载体与状态 |
|---|---|---|
| **1. 离散音符与演奏法** | 音高 / 鼓件、小节拍位置、时值、力度、微时差、弦品、演奏法语义标记（推弦 / 滑音 / 闷音 / 鬼音等） | AMR 文本 ↔ REAPER MIDI（P0/P1 已实现基础音符与 CC；语义鼓件与演奏法映射规划中） |
| **2. 连续控制与自动化** | CC1 / CC11 / CC64、Pitch Bend、轨道音量 / 声像 / 发送与 FX 参数自动化包络 | MIDI CC 已无损支持；轨道/FX 包络接口于 P2 补齐 |
| **3. 轨道、FX 与路由拓扑** | 轨道增删/命名/静音/独奏、FX 链列表与带单位格式化参数读写、总线与发送路由（**与音符层显式解耦**） | `daw_arrange` / `daw_fx` 已实现基础能力；插件参数清单（Manifest）自动采样于 P2 补齐 |
| **4. 音频反馈信号** | 经用户当前虚拟乐器与 FX 链离线渲染出的局部音频切片，供模型直听并闭合“写 → 听 → 改”验证环 | Scoped Render + RMS 静音体检 + `@iki/llm-pi-ai-audio` |

### 可插拔领域包（Domain Packs）

在通用控制信号内核之上，针对特定乐器或制作场景的专业知识以**可插拔领域包（Domain Pack）**挂载（位于规划中的 `packages/music-ops`），每个领域包包含四部分：

1. **乐器/映射画像（Profile & Map）**：例如鼓件音高映射（自动探测 REAPER `MIDINoteNames` 或回退 GM 鼓图）、音域、键位切换表。
2. **语义视图（Semantic Projection）**：在不破坏底层无损 AMR 的前提下，向模型投影更易推理的语义别名（如鼓轨视图用 `kick / snare / hh_c / hh_o / crash` 替代裸音高 `C2 / D2 / F#2`）。
3. **确定性变换与校验（Layer 0 Transforms + Playability Linter）**：0 Token 本地确定性操作（量化、摇摆、人性化、按件筛选/调整力度）以及写入前的物理可演奏性检查。
4. **语境快捷动作（Inspector Traits）**：自动注入到 ReaImGui 检查器的场景化按钮。

- **v1 旗舰领域包：Drum Domain Pack（鼓轨）**——率先打通端到端闭环。
- **后续领域包**：Bass / Keys / Guitar（弦品 + 键位切换 + 手指跨度校验）/ Mixing（频率冲突诊断与 FX 链建议）。

---

## 3. 总体架构与宿主机边界（`DawHostPort`）

CoNote 严格分离 **DAW 无关核心（Core）**、**宿主机适配端口（`DawHostPort`）** 与 **Agent 运行时（iKi）**。

```mermaid
flowchart TB
  subgraph HOST["REAPER 宿主机进程（v1 Reference Host）"]
    UI["CoNote Inspector（ReaImGui）\n主题色融合 · 4 态自适应 · 零 AI 术语"]
    BR["CoNote_Bridge.lua\n主线程 defer · 单步 Undo · baseHash 校验\n选区含 MIDI_EnumSelNotes · 提案 Take"]
    ENG["REAPER 核心与渲染引擎\n轨道 / MIDI / FX / 任意虚拟乐器\n140x 离线影子渲染"]
    UI <--> BR
    BR <--> ENG
  end

  subgraph CORE["CoNote DAW 无关核心（Node >=24）"]
    PORT["DawHostPort 抽象边界\n（v1: ReaperHostAdapter · 未来: M4L / DAWproject）"]
    DAEMON["packages/daemon（iki daw 外壳）\n消费 prompts/replies · 绑定 threadId\nCodex OAuth / API Key 一键引导"]
    OPS["packages/music-ops\n可插拔 Domain Packs（Drum v1）\nLayer 0 确定性变换 · Playability Linter"]
    AMR["packages/amr + packages/rpp\n无损 AMR / Patch / Scope Lock"]
    TOOLS["packages/mcp + packages/bridge\n粗粒度工具集 · Scoped Render · RMS 静音体检"]
    DAEMON --> TOOLS
    TOOLS --> OPS
    TOOLS --> AMR
    TOOLS --> PORT
  end

  subgraph IKI["iKi Agent 运行时（独立 Monorepo）"]
    HARNESS["iKi Harness + ptc 编排\n静态 systemPrompt（保 KV-Cache）\n每轮增量 system_reminder name=daw"]
    PLUG["@iki/llm-pi-ai-audio（零 fork PiAI）\nonPayload 音频重写 · 历史音频脱水"]
    AUTH["~/.iki 会话存储 & OAuth 凭据"]
    HARNESS --> PLUG
    HARNESS --> AUTH
  end

  subgraph MODELS["多模态与分级模型"]
    CODEX["Track A: openai-codex-responses\nChatGPT/Codex OAuth · SSE 内联音频"]
    API["Track B: openai-responses\nAPI Key · 短切片内联 / Files API 缓存"]
    FAST["Layer 1 轻量文本模型\n路由 / 标题 / 简单意图"]
  end

  BR <-->|"原子文件邮箱（P1）\n可选 C++ WebSocket（P2）"| PORT
  UI -.->|"prompts/ & replies/"| DAEMON
  DAEMON <--> HARNESS
  PLUG --> CODEX
  PLUG --> API
  HARNESS --> FAST
```

### 为什么以 REAPER 作为 v1 Reference Host，同时保留 `DawHostPort`

- **REAPER 的不可替代优势**：工程文件 `.rpp` 是纯文本且结构规整（实测逐字节可还原）；原生脚本 API 开放度极高（含 `MIDI_GetAllEvts/SetAllEvts`、`MIDI_EnumSelNotes`、`SetProjExtState`、`GetThemeColor`）；无头影子实例 `-newinst -nosplash -renderproject` 可实现 ~140x 实时离线渲染。
- **`DawHostPort` 解耦边界**：AMR、Domain Packs、Scope Lock、Playability Linter、交互状态机与工具合约**完全不依赖 REAPER 私有概念**，全部通过 `DawHostPort` 接口访问宿主（`snapshot` / `applyMidi` / `arrange` / `fx` / `scopedRender` / `extState`）。v1 实现 `ReaperHostAdapter`（实时桥接 + `.rpp` 文件双模式），未来可平滑接入 Ableton Live（Max for Live 适配器）或开放格式 DAWproject。

### 用 `packages/daemon`（`iki daw` 外壳）补齐 `CoNote.lua` → `iKi` 闭环

当前 P1 的 `CoNote.lua` 已能把用户提问写入 `~/.conote/bridge/prompts/` 并轮询 `replies/`，但尚缺少常驻消费进程。规划中的 `packages/daemon` 对应 iKi 的 **`iki daw` 交互外壳**（与 `@iki/im`、`@iki/web` 同层），负责：

1. **接管双向对话流**：监听 `prompts/`，按工程绑定的 `threadId`（存于 `SetProjExtState("CoNote", "threadId")`）恢复或新建 `~/.iki` 会话，把流式进展与结构化提案结果写回 `replies/` 驱动 ReaImGui 面板刷新。同一个工程线程也能在 iKi CLI / Web / 飞书里无缝接续。
2. **死守 iKi 的 KV-Cache 不变量**：`systemPrompt` 保持**完全静态**（不包含任何会逐轮变化的工程状态）；每轮通过 `<system_reminder name="daw">` 仅注入**相对上一轮的工程增量（选区变化、改动的轨道/Item 摘要、当前 Domain Pack 提示）**，避免缓存失效导致延迟与费用暴涨。
3. **托管零门槛认证**：封装 iKi 既有的 `openai-codex` OAuth 登录流程与 API Key 配置，让 ReaImGui 面板里的“一键登录”按钮直接完成授权。

---

## 4. 三层上下文感知与 AMR 语义表示

| 感知层 | 内容与载体 | 成本 | 进入上下文时机 |
|---|---|---|---|
| **L1 符号层** | 速度/拍号/标记、轨道与 FX 摘要、选区与 MIDI 音符（AMR 文本） | 低且精确 | 常驻。每轮以 `<system_reminder name="daw">` 注入增量，遵守 KV-cache 规则 |
| **L2 听觉层** | 局部渲染（`<=30s`）→ RMS 静音体检 → 单声道 MP3/WAV → `input_audio` | 中–高（600–1200 tokens/min） | **双通道**：主循环通过 `@iki/llm-pi-ai-audio` 直听（细粒度共创/A-B 评审）；重型整曲扒谱走侧车子代理 `daw_listen` / `transcribe` 隔离上下文体积 |
| **L3 实时层（P2）** | `Audio_RegHardwareHook` 维护环形缓冲，捕获“我刚弹的最后 N 秒” | 中 | 用户主动触发“听我刚弹的”时 |

> [!IMPORTANT]
> **音频脱水与安全红线**：详见 [pi-ai-audio-plugin.md](./pi-ai-audio-plugin.md) 与 [llm-strategy.md](./llm-strategy.md)。核心铁律包括：仅允许 `wav/mp3/m4a/webm/ogg/pcm`（**严禁 FLAC**）；发送前必须通过 RMS 静音体检；历史轮次音频在窗口/压缩边界自动脱水为文本摘要（保留当前轮 + 上一轮原始音频），兼顾听觉记忆与 KV-cache 稳定性。

### AMR（Agent Music Representation）

AMR 是一种面向 Agent 推理、能与 REAPER MIDI **逐字节无损互转**的紧凑文本表示（已在 `packages/amr` 实现并通过 30+ 项单测与音频位相同验证）：

```text
amr 1
ppq 960
tempo 1.1 120 4/4
track 3 "Gtr Clean" · inst=Ample Guitar (tab) · range=E2-D6
item i7 · start=9.1 · len=17.1 · take=t2 · active=1 · next=44
b9 | cc 1 64 127 | n41 E3 1 q v92 s6f0 | n42 B3 2 e v80 s5f2 | n43 G#3 2.480 e v78 s4f1
chords: 9.1 E | 10.1 C#m7 | 11.1 A(add9) | 12.1 B
```

- **精确时间与无损事件序**：小节.拍 + 整数 tick 换算避免浮点累积误差；同 tick 事件按默认序（off → CC → on）推断，反常序用显式 `-n41` 保真；孤立/畸形 MIDI 事件降级为 raw 事件原样保留。
- **Drum Domain Pack 语义投影（规划中）**：针对鼓轨，在快照视图中附加鼓图头（如 `map=gm` 或自动读取的 `MIDINoteNames`），允许模型用语义件名（`kick`、`snare`、`hh_c`、`hh_o`）阅读和提交 patch，底层仍无损落盘为标准 MIDI 音高。
- **演奏法与 `why` 是一等公民**：每个 `PatchOp` 可携带 `why` 教学理由；演奏法语义标记（`!bend,slide`、`!ghost`）由乐器画像映射至对应虚拟乐器的键位切换/CC，而非混入 FX 链。

### 格式与协议地图

| 类别 | 格式 / 协议 | 在 CoNote 中的定位 |
|---|---|---|
| 符号（唯一数据源） | **REAPER MIDI**（经 AMR 无损读写） | 核心读写源 |
| 符号（交换，P3） | SMF `.mid`、MusicXML、Guitar Pro `.gp` | 导入/导出适配器（GP 候选 alphaTab，兜底 MusicXML） |
| 音频 | WAV（工作与体检）、MP3 96k 单声道（默认模型上传） | 渲染与 `listen` 载体。**模型 `input_audio` 仅收 `wav/mp3/m4a/webm/ogg/pcm`，不收 FLAC** |
| 工程文件 | `.rpp`（纯文本，逐字节还原）、DAWproject（P3） | v1 原生读写 `.rpp`；P3 扩展开放交换格式 |
| 插件 | VST2/VST3/AU/CLAP（黑盒参数控制）；**JSFX**（纯文本 DSP，Agent 可读可写） | 不替代用户音源；JSFX 兼作零依赖草稿音源与教学工具 |
| 外部控制面 | OSC、MCU/HUI、REAPER Web Remote | 面向人的硬件/网页控制面，**不作为 Agent 通道** |

---

## 5. 四层人机共创护栏（Four-Tier Guardrails）

为了确保“细粒度控制”与“绝不破坏用户心血”不是口号，CoNote 在协议与工具层强制实施四道防线：

| 层级 | 护栏机制 | 解决的风险 | 落点 |
|---|---|---|---|
| **1. 细粒度选区上下文** | 同时采集时间选区、选中轨道、选中 Item 以及**钢琴卷帘内选中的具体音符（`MIDI_EnumSelNotes`）** | 用户只想改第 7 小节的两个军鼓，模型却把整段 8 小节重写 | `CoNote_Bridge.lua` → `daw_snapshot` |
| **2. 工具层硬性 Scope Lock** | 工具入参显式声明锁定作用域（`allowedRange`、`allowedTracks`、`allowedPitches/DrumPieces`）；在应用 Patch 前逐条硬校验，越界即拒绝 | 仅靠 Prompt 叮嘱“别碰踩镲”极易被模型忽略 | `packages/amr` + `packages/music-ops` + `packages/mcp` |
| **3. `baseHash` 乐观并发锁** | `daw_snapshot` 为目标 Item MIDI 流生成内容摘要 `baseHash`；`project.apply_midi` 写入前在 REAPER 主线程复算当前哈希，不一致则安全中止（`CONFLICT_STALE_BASE`） | **TOCTOU 并发覆盖**：AI 思考的 5 秒内用户手动改了音符，AI 写回时把用户的新修改覆盖掉 | `packages/bridge` + `CoNote_Bridge.lua` |
| **4. 非破坏性提案 + 单 Undo + `why` 持久化** | 创意改写默认写入新 Take（或并排示范轨），全部突变包裹在单个 `Undo_BeginBlock/EndBlock` 中（一次 `Cmd+Z` 完整撤回）；改动 Diff 与 `why` 理由持久化至 `PROJEXTSTATE` | 难以对比 AI 改了什么、撤回碎成几十步、工程重开后教学批注丢失 | `CoNote_Bridge.lua` + `packages/rpp` |

> [!NOTE]
> 这四层护栏在 UI 上对零基础用户几乎无感——他们只看到“只改我选中的部分”开关和“撤回”按钮，无需理解 `baseHash` 或 `MIDI_EnumSelNotes`。具体交互规则见 [interaction-modes.md](./interaction-modes.md)。

---

## 6. 工具设计、三层执行分工与渲染闭环

### 三层执行分工（详见 [llm-strategy.md](./llm-strategy.md)）

- **Layer 0：确定性本地 TS 变换（0 Token，零延迟）**——`packages/music-ops` 直接执行量化、摇摆（Swing）、轻度人性化、按乐器/鼓件过滤与力度缩放、Playability Linter。不该让大模型花 Token 去算 16 分音符网格。
- **Layer 1：轻量快速文本模型**——处理意图路由、会话标题、简单参数查询与基础整理。
- **Layer 2：GPT-6.3 Astra（原生音频主力）**——负责需要听觉判断与音乐审美的核心任务：节奏/旋律创作、局部精修、听审点评、分轨扒谱与教学讲解。

### 粗粒度工具面（MCP Code Mode + `ptc` 脚本编排）

保持“工具少而粗”，并复用同一套 API 暴露给 iKi `ptc`（单轮脚本批量操作多轨/多小节，消除低效往返）：

| 工具 | 作用 | 当前状态 |
|---|---|---|
| `daw_status` | 检查桥接心跳、工程元数据、选中摘要与绑定线程 | **已实现**（`packages/mcp`） |
| `daw_snapshot` | 输出 AMR 快照、轨道/FX 列表、选区（含规划中的选中音符）与 `baseHash` | **已实现**（基础版；待补选中音符与 `baseHash`） |
| `daw_edit` | 应用 AMR Patch（带 `why`），强制 Scope Lock，默认写提案 Take + 单 Undo 块 | **已实现**（基础版；待补 Scope Lock 与 `baseHash` 校验） |
| `daw_arrange` | 轨道增删/静音/独奏、时间选区、走带控制、时间轴 Marker/Region 批注 | **已实现** |
| `daw_fx` | 列出 FX 及带单位格式化参数、添加 FX、设置归一化参数 | **已实现** |
| `daw_render` | 离线/局部切片渲染 + 强制 RMS 静音体检 | **已实现**（待补 `RENDER_RANGE` 局部切片） |
| `daw_listen` | 渲染并调用音频通道理解声音（侧车工具，与主循环直听互补） | **已实现**（API Key 路径；待接 Codex 双轨与主循环插件） |
| `daw_transform` | 调用 Layer 0 确定性乐理变换与 Playability Linter（0 Token） | **规划中**（Phase 1.5） |
| `audio_separate` / `audio_transcribe` | 本地分轨（Demucs/RoFormer）与扒谱辅助流水线 | **规划中**（Phase 2） |
| `daw_lua` | 需显式审批的 REAPER 脚本逃生口 | **规划中**（Phase 2） |

### 渲染闭环与静音免疫

- **不替换虚拟乐器**：REAPER 引擎本身就是渲染器，离线比实时快两个数量级（~140x）。
- **Scoped Render（局部切片渲染）**：优先只渲染选定时间范围（`RENDER_RANGE` + 前后留 1–2 秒混响尾音），把单次听觉闭环控制在 `<=30s` 内，既省渲染时间又严控模型音频 Token。
- **渲染策略**：会话内渲染优先（省去 ~1.1s 进程启动固定开销）、影子实例并发兜底（不打扰主 UI 交互）。
- **发声兜底与健康体检**：内置纯 JSFX 草稿音源（`reaper/Effects/CoNote/conote_draft_synth.jsfx`）与开箱即响的新手鼓组模板；所有送入模型的音频强制过 `measureAudio()` RMS 下限检查，静音立刻报错并指引用户检查音源/路由，绝不把静音送给模型“瞎猜”。

---

## 7. 原生界面、零门槛引导与旗舰鼓轨 Demo 闭环

### 原生语境检查器（Context-Sensitive Inspector）

放弃厚重的内嵌 WebView 聊天框，采用极轻量的 **ReaImGui 原生停靠面板**：

- **视觉融入宿主**：通过 `reaper.GetThemeColor` 同步 REAPER 当前主题配色，外观如同一个原生的 Track / Item Inspector，而非突兀的“AI 开发者调试窗口”。
- **零 AI 术语铁律**：主界面彻底隐藏 `threadId`、`MCP`、`RPCs handled`、`AMR`、`LIVE BRIDGE ACTIVE`、`baseHash` 等技术词汇，统一收进底部默认折叠的 **Diagnostics（诊断信息）** 抽屉。
- **4 种自适应状态与 4 种写入模式**：完整的状态流转、按钮文案映射与渐进式新手成长路径详见 [interaction-modes.md](./interaction-modes.md)。

### 零门槛首次启动（Zero-Barrier Onboarding）

1. **一键认证**：在面板内直接触发 ChatGPT/Codex OAuth 一键登录（复用 iKi 现有 `openai-codex` OAuth，免去单独购买 API 额度门槛），或填写 OpenAI API Key；也允许“暂不登录”，立即使用所有 Layer 0 本地确定性节奏工具。
2. **开箱即响的 Starter 工程**：一键新建内置鼓组示范工程（绑定随仓分发的 JSFX / 免费鼓组采样，自动配置好通道与默认音色），确保完全零基础的新手第一分钟就能听到真实声音，彻底绕开“没挂 VST 导致静音失败”的头号劝退点。

### v1 旗舰端到端闭环：4 小节鼓轨共创与教学

以鼓轨作为第一个完整打通所有架构支柱的演示闭环：

1. **框选并起稿**：用户在 Starter 工程中选中第 1–4 小节，点击快捷按钮“生成基础律动”（或输入自然语言）。Agent 通过 Drum Domain Pack 写出语义鼓组律动，经 Playability Linter 检查无四肢冲突后，以单 Undo 块落盘。
2. **局部渲染与直听审校**：自动触发 4 小节 Scoped Render（通过 RMS 体检），经 `@iki/llm-pi-ai-audio`（Codex OAuth SSE 或 API Key）直接送入 GPT-6.3 Astra 主循环听觉审听。
3. **Scope Lock 定向精修**：用户觉得踩镲很满意、但底鼓与军鼓不够有推动感——开启 Scope Lock（仅解锁底鼓与军鼓，锁定踩镲）。Agent 修改后经 `baseHash` 与工具层 Scope Lock 双重校验，写入**同轨提案 Take**。
4. **零术语 A/B 对比与 `why` 教学**：检查器自动切换至 Proposal Review 态。用户一键循环切换“听原版 / 听新版”，点击“下一步”按步骤听懂为什么第 3 小节反拍加了一个切分底鼓与鬼音军鼓，最后点击“采纳”或“放弃”。

---

## 8. 关键架构决策记录（ADR 汇总）

| 编号 | 决策主题 | 最终结论 | 核心理由 |
|---|---|---|---|
| **ADR-1** | 音频进入 iKi 的方式 | **内部 Monorepo 插件 `@iki/llm-pi-ai-audio`**（零 fork PiAI，利用 `onPayload` 钩子），双轨支持 Codex OAuth + API Key，并与侧车 `daw_listen` 互补 | 保持 PiAI 极简无 fork 维护负担；让拥有 ChatGPT/Codex 订阅的创作者零额外费用即可直连 Astra 原生听觉 |
| **ADR-2** | 工具协议与执行分层 | 粗粒度 MCP 工具 + Code Mode + `ptc` 脚本编排；叠加 Layer 0 确定性变换层 | MCP 低效源于细粒度工具设计而非协议本身；简单机械改拍不应消耗任何 LLM Token |
| **ADR-3** | DAW 内界面技术选型 | **原生 ReaImGui 语境检查器**（同步 `GetThemeColor`，折叠诊断信息） | 极致轻量、跨平台稳定、零浏览器内存负担、视觉真正融入 DAW |
| **ADR-4** | REAPER 进程间通信 | P1 采用原子文件邮箱（零编译、易测试、已跑通 56 项测试）；P2 在需要低延迟 L3 实时音频钩子时平滑替换为 C++ WebSocket 扩展 | 传输层完全封装在 `DawHostPort` / `packages/bridge` 之后，上层零改动 |
| **ADR-5** | 仓库与代码边界 | DAW 相关全部留在 `CoNote`（AMR / RPP / Bridge / Music-Ops / Daemon / REAPER Scripts）；`iKi` 仅增加通用能力（`@iki/llm-pi-ai-audio`、`iki daw` 外壳接口） | 职责清晰，便于社区贡献者在无需改动 iKi 内核的情况下参与 CoNote 开发 |
| **ADR-6** | 首秀范围与扩展性 | 底层建**通用控制信号引擎 + `DawHostPort`**，表层以 **Drum Domain Pack** 作为 v1 旗舰首秀 | 既发挥 GPT-6.3 Astra 极强的节奏能力做出惊艳 Demo，又绝不把架构锁死成单一用途的鼓机工具 |

---

## 9. 仓库结构与演进路线

### Monorepo 目录规划（标注当前状态）

```text
CoNote/
├── packages/
│   ├── amr/            # [已实现] 无损 AMR <-> REAPER MIDI 编解码、Patch、TempoMap
│   ├── rpp/            # [已实现] 逐字节无损 .rpp 行树解析、语义编辑与序列化
│   ├── bridge/         # [已实现] DawHostPort 协议、原子文件邮箱客户端、RMS 音频体检与编码
│   ├── mcp/            # [已实现] 7 个粗粒度 DAW MCP 工具（实时 REAPER / .rpp 双模式）
│   ├── daemon/         # [规划中 P1.5] iki daw 外壳：消费 prompts/replies、KV-cache 增量维护、OAuth 引导
│   └── music-ops/      # [规划中 P1.5] Domain Packs（Drum v1）、Layer 0 确定性变换、Playability Linter
├── reaper/
│   ├── Scripts/CoNote/ # [已实现] CoNote_JSON.lua / CoNote_Bridge.lua / CoNote.lua（P1.5 升级为 4 态检查器）
│   ├── Effects/CoNote/ # [已实现] conote_draft_synth.jsfx（纯 JSFX 兜底音源）
│   └── Templates/      # [规划中 P1.5] 开箱即响的 Starter 鼓组模板工程
├── src/                # [已实现] cli.ts（snapshot/edit/render）与 mcp.ts 入口
├── scripts/            # [已实现] install-reaper.ts（软链脚本与 JSFX 到 REAPER 资源目录）
├── spikes/             # [已实现] P0/P1 实测探针（含 listen.ts 与 listen_codex.ts）
└── docs/               # 架构、交互规范、音频插件设计、LLM 策略与实测记录

# 配套位于 iKi Monorepo：
# iKi/packages/llm-pi-ai-audio/  # [规划中 P1.5] @iki/llm-pi-ai-audio（零 fork PiAI 原生音频插件）
```

### 阶段总览（与 [ROADMAP.md](../ROADMAP.md) 对齐）

| 阶段 | 核心目标 | 当前状态 |
|---|---|---|
| **P0 基础风险验证** | AMR 无损往返与位相同音频、140x 离线影子渲染、静音体检 | **已完成（核心链路全通过）** |
| **P0.5 实网音频与 Codex 额度验证** | 运行 `npm run p0:listen` 与 `npm run p0:listen:codex`，实测 GPT-6.3 Astra `input_audio` 与 Codex SSE 路径 | **待实测（Help Wanted — 最高优先级）** |
| **P1 最小闭环（桥接 + MCP）** | `.rpp` 逐字节编辑、提案 Take 语义实测、`CoNote_Bridge.lua` 实时桥接、7 个 MCP 工具、56 项测试 | **已完成** |
| **P1.5 旗舰鼓轨 Demo 与零门槛闭环** | `packages/daemon`（`iki daw`）、Drum Domain Pack（`packages/music-ops`）、四层护栏（`MIDI_EnumSelNotes` / Scope Lock / `baseHash` / `why` 持久化）、ReaImGui 4 态检查器 + Starter 工程、`@iki/llm-pi-ai-audio` 实测 | **下一里程碑（可并行认领）** |
| **P2 教学模式与完整控制信号** | 分步 `why` 教学回放器、并排示范轨工作流、CC/自动化包络、FX 参数清单自动探测、吉他演奏法与扒谱教学闭环、L3 实时环形缓冲 | **规划中** |
| **P3 生态与多宿主扩展** | `.gp` / MusicXML 导入导出、`DawHostPort` 新宿主适配（Ableton M4L / DAWproject）、多领域包与多模型音频方言 | **规划中** |
