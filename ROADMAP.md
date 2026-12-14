# CoNote Roadmap

> 简体中文（含标准英文技术术语与认领标签）。完整架构见 [`docs/architecture.md`](docs/architecture.md)，交互行为规范见 [`docs/interaction-modes.md`](docs/interaction-modes.md)，PiAI 音频插件规格见 [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md)，模型与 Token 策略见 [`docs/llm-strategy.md`](docs/llm-strategy.md)。

CoNote 面向**开发者、音乐人、DAW 玩家以及带着自己 AI Coding Agent 与 Token 额度的开源协作者**开放共建。整个路线图按可独立并行认领的工作流（Workstream）拆解——**无需 API Key 的本地工程工作占 Phase 1.5 的主体**，而持有 GPT-6.3 Astra API Key 或 ChatGPT/Codex OAuth 订阅额度的贡献者，可以第一时间认领置顶的 Phase 0.5 实测任务。

## 目录（Table of Contents）

- [认领标签说明](#认领标签说明) · [当前已完成基线（P0 + P1）](#当前已完成基线p0--p1-已验证能力)
- **[Phase 0.5 — Live Audio & Codex Quota Verification](#phase-05--live-audio--codex-quota-verificationhelp-wanted--最高优先级)** *(Help Wanted · Top Priority)*
  - [Workstream 0.5A — OpenAI API Key 路径实测](#workstream-05a--openai-api-key-路径实测openai-responses) `[Needs Astra/Codex Quota]`
  - [Workstream 0.5B — Codex OAuth 订阅额度路径实测](#workstream-05b--codex-oauth-订阅额度路径实测openai-codex-responses) `[Needs Astra/Codex Quota]`
- **[Phase 1.5 — Flagship Drum Demo & Zero-Barrier Loop](#phase-15--flagship-drum-demo--zero-barrier-loop鼓组旗舰-demo-与零门槛闭环)**
  - [Workstream A — `packages/daemon`（`iki daw` 外壳与会话桥接）](#workstream-a--packagesdaemoniki-daw-外壳与会话桥接) `[Keyless / Local Only]`
  - [Workstream B — Drum Domain Pack（`packages/music-ops`）](#workstream-b--drum-domain-packpackagesmusic-ops) `[Keyless / Local Only]` `[Good First Task]`
  - [Workstream C — REAPER Bridge 升级](#workstream-c--reaper-bridge-升级选区精细化并发锁局部渲染与教学元数据) `[Keyless / Local Only]`
  - [Workstream D — ReaImGui Context Inspector v2](#workstream-d--reaimgui-context-inspector-v2零门槛与原生感面板) `[Keyless / Local Only]` `[Good First Task]`
  - [Workstream E — Internal PiAI Audio Plugin（`@iki/llm-pi-ai-audio`）实网 E2E](#workstream-e--internal-piai-audio-pluginikillm-pi-ai-audio实网-e2e-与脱水基准) `[Needs Astra/Codex Quota]`
- **[Phase 2 — Teaching Mode & Full Control Signals](#phase-2--teaching-mode--full-control-signals教学调试器与完整控制信号)**
  - [Workstream 2A — 分步 `why` 教学播放调试器 & 双轨/提案协同流](#workstream-2a--分步-why-教学播放调试器--双轨提案协同流) `[Keyless / Local Only]`
  - [Workstream 2B — 连续控制信号（CC / Automation）与 FX Manifest](#workstream-2b--连续控制信号cc--automation与-fx-manifest-自动探测) `[Keyless / Local Only]`
  - [Workstream 2C — 吉他演奏法与"扒谱 → 教学"闭环](#workstream-2c--吉他演奏法与扒谱--教学闭环) `[Needs Astra/Codex Quota]`
  - [Workstream 2D — L3 实时音频环形缓冲](#workstream-2d--l3-实时音频环形缓冲听我刚才弹的) `[Keyless / Local Only]`
- **[Phase 3 — Ecosystem & Multi-DAW](#phase-3--ecosystem--multi-daw生态互通与多-daw-适配)**
  - [Workstream 3A — `.gp` 与 MusicXML 导入导出适配器](#workstream-3a--gpguitar-pro与-musicxml-导入导出适配器) `[Keyless / Local Only]`
  - [Workstream 3B — `DawHostPort` 多 DAW 适配器](#workstream-3b--dawhostport-多-daw-适配器ableton-max-for-live--dawproject) `[Keyless / Local Only]`
  - [Workstream 3C — 更多 Domain Packs（Bass / Keys / Guitar / Mixing）](#workstream-3c--更多-domain-packsbass--keys--guitar--mixing) `[Keyless / Local Only]` `[Good First Task]`
  - [Workstream 3D — 多模型原生音频方言适配](#workstream-3d--多模型原生音频方言适配gemini--开源音频模型) `[Needs Astra/Codex Quota]`

## 认领标签说明

| 标签 | 含义 |
|---|---|
| `[Needs Astra/Codex Quota]` | 需要真实 GPT-6.3 Astra API Key 或 ChatGPT/Codex OAuth 订阅额度进行联调/实测（严禁伪造响应） |
| `[Keyless / Local Only]` | 无需任何 LLM API Key 或订阅，本地 Node >= 24（涉及 DAW 面板/桥接的条目需 REAPER 7.x）即可开发与验收 |
| `[Good First Task]` | 模块边界清晰、可独立单测，适合首次参与 CoNote 或人机结对快速落地 |

**如何认领**：认领前请先阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md)，在对应 Issue 留言或新建认领 Issue 声明 Workstream 编号与负责目录，避免多个贡献者（及其 AI Coding Agent）重复修改同一文件。

---

## 当前已完成基线（P0 + P1 已验证能力）

- ✅ **AMR ⇄ REAPER MIDI 无损往返**：`packages/amr`，249 音符 + 43 控制器事件逐字节往返一致，仅凭 AMR 重建工程渲染出的音频逐比特一致（[`docs/p0-findings.md`](docs/p0-findings.md)）。
- ✅ **`.rpp` 逐字节读写与提案 Take 语义**：`packages/rpp`、`npm run p1:takes` 验证 REAPER 默认播放最后一个 take（无需 `TAKE SEL`），64 条 patch 写入第 9–16 小节贝斯且前 8 小节逐比特不变（[`docs/p1-notes.md`](docs/p1-notes.md)）。
- ✅ **离线渲染与影子实例**：固定启动耗时 ~1.1s + 边际 ~14ms/小节（~140x 实时）；macOS 并发影子实例不弹窗且输出逐位相同；`packages/bridge` 已内置 `ffmpeg volumedetect` 静音体检。
- ✅ **实时扩展桥接 + MCP Server + ReaImGui 初版面板**：`packages/bridge`、`packages/mcp`、`reaper/Scripts/CoNote/`，当前 `npm test` **56 项全绿**。

---

## Phase 0.5 — Live Audio & Codex Quota Verification（Help Wanted · 最高优先级！）

> **为什么置顶？** 维护者目前没有在用 GPT / Codex 订阅，因此 P0 中"音频能否经由两条通道真正进入 GPT-6.3 Astra"仍是唯一未闭合的实测缺口。所有探针脚本已经就绪且遵循"无凭证即以 exit code 2 退出、绝不造假"原则。如果你有 ChatGPT/Codex 订阅额度或 OpenAI API Key，跑通以下探针并提交实测记录就是当前最高价值的贡献！

### Workstream 0.5A — OpenAI API Key 路径实测（`openai-responses`）
- **标签**：`[Needs Astra/Codex Quota]`
- **目标**：验证通过 OpenAI API Key（`https://api.openai.com/v1/responses`）发送 REAPER 离线渲染音频（MP3/WAV，**严禁 FLAC**），对比 Files API `file_id` 与 `--inline` base64 `audio_url` 两条路径的延迟、体积上限、token 计费与音乐理解质量。
- **负责目录 / 文件**：
  - [`spikes/p0/listen.ts`](spikes/p0/listen.ts)（仅在发现协议差异时修补）
  - [`docs/p0-findings.md`](docs/p0-findings.md)（补充实测数据与结论）
- **验收标准**：
  1. 在真实环境完成至少一次默认 `file_id` 路径与一次 `--inline` 路径实测（含 8 秒和 30 秒样本），确认模型准确描述出音色/和声/小节结构。
  2. 记录真实首字节/总耗时、上传大小、input/output token 消耗以及遇到的任何报错或格式限制至 `docs/p0-findings.md`（脱敏，不得泄露任何 Key 或账单信息）。
  3. 验证静音检测与不支持格式（如 FLAC）的失败边界行为。
- **验证命令**：
  ```bash
  npm run reaper:install
  CONOTE_API_KEY=<your-key> npm run p0:listen
  CONOTE_API_KEY=<your-key> npm run p0:listen -- --inline
  ```

### Workstream 0.5B — Codex OAuth 订阅额度路径实测（`openai-codex-responses`）
- **标签**：`[Needs Astra/Codex Quota]`
- **目标**：验证通过 iKi 既有的 ChatGPT/Codex OAuth 登录凭证访问 `https://chatgpt.com/backend-api`（`openai-codex-responses`），确认内联 `audio_url`（`data:audio/mpeg;base64,...`）+ `transport: "sse"` 绕过无 `/v1/files` 与 WebSocket 帧上限（`code 1009`）限制的可行性，并实测 `gpt-6.3-astra` 模型 capability 覆盖是否畅通。
- **负责目录 / 文件**：
  - [`spikes/p0/listen_codex.ts`](spikes/p0/listen_codex.ts)（仅在发现真实网关差异时修补）
  - [`docs/p0-findings.md`](docs/p0-findings.md)（补充 Codex 路径实测结论）
- **验收标准**：
  1. 先无凭证运行 `--dry-run` 验证 payload 结构，再使用真实 Codex OAuth token（`~/.iki/agent/auth.json` 或 `CONOTE_CODEX_TOKEN` / `CODEX_ACCESS_TOKEN`）完成真实请求。
  2. 记录 SSE vs WebSocket 行为、最大可接受音频时长/大小、是否成功路由至 `gpt-6.3-astra`、以及真实延迟与回复质量到 `docs/p0-findings.md`（严禁泄露 OAuth token 或 Account ID）。
  3. 保持无凭证调用时严格以退出码 `2` 清晰报错。
- **验证命令**：
  ```bash
  npm run p0:listen:codex -- --dry-run
  npm run p0:listen:codex -- --transport sse
  ```

---

## Phase 1.5 — Flagship Drum Demo & Zero-Barrier Loop（鼓组旗舰 Demo 与零门槛闭环）

> **阶段目标**：把"选 4 小节鼓组 → 生成基础律动 → 局部渲染 → Astra 直接听音审阅 → Scope Lock 只精修军鼓/底鼓 → A/B Take 对比与 `why` 讲解"跑成零门槛的旗舰闭环。鼓组是 v1 首发 Domain Pack（实测表明 GPT-6.3 Astra 对复杂节奏的敏锐度极高），所有通用能力均沉淀在 `Control Signals + DawHostPort` 引擎层，而非写死鼓组特例。

### Workstream A — `packages/daemon`（`iki daw` 外壳与会话桥接）
- **标签**：`[Keyless / Local Only]`
- **目标**：打通 `CoNote.lua` 提示词队列到 iKi 会话的最后一公里，实现常驻本地 daemon，自动绑定工程 `threadId`，将 REAPER 实时变更增量作为 `<system_reminder>` 注入（严格维护 iKi 静态 `systemPrompt` 的 KV-cache 不变式），并暴露一键 ChatGPT/Codex OAuth 登录与 API Key 配置入口。
- **负责目录 / 文件**：
  - `packages/daemon/`（新建，含 `src/` 与 `tests/`）
  - `src/daemon.ts`（入口脚本，如需）
- **验收标准**：
  1. 启动 daemon 后能轮询/消费 `CoNote_Bridge.lua` 写入的提示词队列，并把流式/最终回复、提案元数据写回面板可读通道。
  2. 工程级 `threadId` 经由 `project.extstate` 持久化；重新打开同一工程能恢复对话上下文。
  3. 提供 mock LLM driver 的端到端集成测试，验证静态 `systemPrompt` 不被动态工程状态污染（增量只走 `<system_reminder>`），且支持 Codex OAuth 登录触发流程（可 mock 回调）。
- **验证命令**：
  ```bash
  npm test
  node --test "packages/daemon/tests/*.test.ts"
  ```

### Workstream B — Drum Domain Pack（`packages/music-ops`）
- **标签**：`[Keyless / Local Only]` `[Good First Task]`
- **目标**：构建通用控制信号之上的首个可插拔 Domain Pack —— **Drum Domain Pack**，提供 0-token 确定性音乐操作（Layer 0）与演奏性校验，避免模型在机械编辑上浪费 token 或写出物理上不可演奏的鼓谱。
- **负责目录 / 文件**：
  - `packages/music-ops/`（新建，含 `src/` 与 `tests/`）
  - `packages/amr/`（仅在扩展语义鼓谱视图适配器时做向后兼容补充，不破坏现有无损往返）
- **验收标准**：
  1. **Drum Map 识别**：支持读取 REAPER `MIDINoteNames` 映射并回退到标准 GM Drum Map（Kick / Snare / Closed HH / Open HH / Crash / Ride / Toms）。
  2. **语义鼓谱视图**：在无损 AMR 之上提供可读/可按件筛选的鼓件视图（如按 `snare`、`kick` 过滤与 Scope Lock）。
  3. **确定性音乐变换（0 tokens）**：实现 `quantize`（支持网格与力度百分比）、`swing`、`humanize`（时间微偏移 + 力度扰动，带确定性 seed）、`velocityScale` 与 `instrumentFilter`。
  4. **Playability Linter**：静态检测物理不可演奏冲突（例如同一拍超过双脚/双手合理并发数、开合踩镲无闭音互斥、异常超低力度泛音杂音等），返回结构化诊断。
  5. 全模块具备完备单元测试，且所有变换后重新序列化回 MIDI 不破坏非目标鼓件的逐字节内容。
- **验证命令**：
  ```bash
  npm test
  node --test "packages/music-ops/tests/*.test.ts"
  ```

### Workstream C — REAPER Bridge 升级（选区精细化、并发锁、局部渲染与教学元数据）
- **标签**：`[Keyless / Local Only]`
- **目标**：补齐四层 Human-in-the-loop 护栏在 REAPER 桥接层的底层能力，消除并发编辑覆盖（TOCTOU）与整曲渲染浪费，让教学注释与音符选区真正落地进工程。
- **负责目录 / 文件**：
  - [`reaper/Scripts/CoNote/CoNote_Bridge.lua`](reaper/Scripts/CoNote/CoNote_Bridge.lua)
  - [`packages/bridge/`](packages/bridge/)
  - [`packages/mcp/`](packages/mcp/)（透出新增参数与护栏校验）
- **验收标准**：
  1. **MIDI Editor 音符级选区**：通过 `MIDI_EnumSelNotes` 在快照中附带当前选中的音符 ID 集合，支持"只改我选中的这几个音"。
  2. **`baseHash` 乐观并发锁**：`project.snapshot` 返回 item/track 级 `baseHash`；`project.apply_midi` 写入前比对，若用户在 Agent 思考期间改动了同一对象则拒绝覆盖并返回结构化冲突错误。
  3. **Scope Lock 强制校验**：在工具/桥接层硬拦截越界修改（如只允许修改第 9–12 小节的 Snare，越界 patch 直接报错拒写）。
  4. **局部渲染（Scoped Render）**：支持按指定小节/时间范围设置 `RENDER_RANGE` 后快速渲染并执行 RMS 静音体检。
  5. **`why` / Diff 元数据持久化**：通过 `SetProjExtState`（或安全隔离的扩展状态键）持久化每个提案 take 的 `why` 理由与变更摘要，重开工程不丢失。
  6. Node `BridgeClient` ↔ 真实 Lua 5.4 的端到端测试全部通过，且 `luac -p` 零语法错误。
- **验证命令**：
  ```bash
  npm test
  luac -p reaper/Scripts/CoNote/*.lua
  ```

### Workstream D — ReaImGui Context Inspector v2（零门槛与原生感面板）
- **标签**：`[Keyless / Local Only]` `[Good First Task]`
- **目标**：将 [`reaper/Scripts/CoNote/CoNote.lua`](reaper/Scripts/CoNote/CoNote.lua) 从初版原型升级为遵循 [`docs/interaction-modes.md`](docs/interaction-modes.md) 的**上下文感知检视器（Context-Sensitive Inspector）**，让零基础小白打开 REAPER 就能出声、自然协作，界面视觉融入 REAPER 原生主题，不暴露任何 AI 研发黑话。
- **负责目录 / 文件**：
  - [`reaper/Scripts/CoNote/CoNote.lua`](reaper/Scripts/CoNote/CoNote.lua)
  - `reaper/Effects/CoNote/` 或 `reaper/Templates/`（如需内置一键可发声新手鼓组起步工程/预设）
- **验收标准**：
  1. **原生视觉融合**：通过 REAPER `GetThemeColor` 同步主背景/文本/高亮色，保持轻量停靠体验。
  2. **四态自适应界面**：实现 Onboarding（新手引导：一键登录 Codex/填 Key + 一键创建可发声的起步鼓组工程）、Selection Inspector（选区检视）、Proposal Review（A/B 评审条：采纳 / 保留两轨 / A-B 切换 / 撤回）、Overview & Transcription（全曲概览与扒谱入口）。
  3. **零黑话 UX**：主界面绝不出现 `threadId`、`MCP`、`RPCs handled`、`AMR`、`patch` 等技术术语，统一折叠进底部可展开的 Diagnostics 抽屉。
  4. **鼓组快捷操作条**：选中鼓轨时自动显示自然音乐快捷动作（如"加一点摇摆/Swing"、"微调军鼓律动"、"解释这一段"、"做个对照示范"）。
  5. 通过 Lua 5.4 语法校验，并在 REAPER 7.x + ReaImGui 环境下提供截图或录屏验收记录。
- **验证命令**：
  ```bash
  luac -p reaper/Scripts/CoNote/*.lua
  npm run reaper:install
  ```

### Workstream E — Internal PiAI Audio Plugin（`@iki/llm-pi-ai-audio`）实网 E2E 与脱水基准
- **标签**：`[Needs Astra/Codex Quota]`
- **目标**：按照 [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md) 在 `iKi` 仓库内部实现零 fork 的 `@iki/llm-pi-ai-audio`（基于 PiAI 原生 `options.onPayload` 钩子），打通主循环直接听音与双通道（Codex OAuth SSE 内联 + API Key Files API），并验证音频历史脱水（Audio Dehydration）策略的 KV-cache 表现。
- **负责目录 / 文件**：
  - `iKi` 仓库：`packages/llm-pi-ai-audio/`（新建）及 `packages/llm-pi-ai/`、`packages/harness/` 的最小挂载点（详见 [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md)）
  - `CoNote` 仓库：[`docs/p0-findings.md`](docs/p0-findings.md) 或新基准报告记录
- **验收标准**：
  1. 不 fork、不修改 `@earendil-works/pi-ai` 源码，纯通过 `onPayload` 完成音频内容注入与模型 capability 覆盖（`gpt-6.3-astra`）。
  2. 单元测试覆盖：白名单校验（拦截 FLAC）、RMS 静音拦截、<=30s 分片校验、Codex 自动切 `transport: "sse"`、历史脱水（仅保留当前轮 + 上一轮原始音频，更早轮次在压缩边界脱水为文本摘要）。
  3. 实网 E2E：在真实 Codex OAuth 或 API Key 环境下跑通 4 轮多轮鼓组共创对话，实测记录多轮 token 增长曲线与缓存命中情况。
- **验证命令**：
  ```bash
  # 在 iKi 仓库中运行插件单测，在 CoNote 仓库中运行回归与探针
  npm test
  npm run p0:listen:codex -- --dry-run
  ```

---

## Phase 2 — Teaching Mode & Full Control Signals（教学调试器与完整控制信号）

### Workstream 2A — 分步 `why` 教学播放调试器 & 双轨/提案协同流
- **标签**：`[Keyless / Local Only]`
- **目标**：实现像代码 Debugger 一样的"分步音乐教学播放"（前进/后退逐步高亮音符变化、循环播放对应小节、展示和声/律动 `why` 理由），并完整落地 [`docs/interaction-modes.md`](docs/interaction-modes.md) 定义的"同轨 Proposal Take"与"伴随教学轨（Companion Teacher Track）"自动路由规则。
- **负责目录 / 文件**：
  - `packages/music-ops/`、`packages/daemon/`、`reaper/Scripts/CoNote/`
- **验收标准**：
  1. 支持把一轮多步修改按步骤在 REAPER 中预览播放，每步均显示对应 `why` 注释。
  2. 明确区分"精修已有声部 → 同轨 Proposal Take"与"示范/新声部对比 → Companion Teacher Track"，且可一键切换"采纳 / 保留两轨 / 撤回"。
- **验证命令**：
  ```bash
  npm test
  luac -p reaper/Scripts/CoNote/*.lua
  ```

### Workstream 2B — 连续控制信号（CC / Automation）与 FX Manifest 自动探测
- **标签**：`[Keyless / Local Only]`
- **目标**：将控制信号引擎从 Note 扩展到完整 CC 曲线、包络自动化（Automation Lanes）与任意虚拟乐器/效果器参数清单，让 Agent 能读懂带单位的真实参数（dB / Hz / ms）而非 0–1 裸浮点。
- **负责目录 / 文件**：
  - `packages/amr/`、`packages/bridge/`、`packages/mcp/`、`reaper/Scripts/CoNote/CoNote_Bridge.lua`
- **验收标准**：
  1. 通过 `TrackFX_GetParamName` / `TrackFX_GetFormattedParamValue` 自动采样生成并缓存插件参数清单（Manifest）。
  2. 支持自动化包络快照与安全写入（包裹在单一 Undo 块内），且不破坏现有 MIDI 逐字节无损测试。
- **验证命令**：
  ```bash
  npm test
  ```

### Workstream 2C — 吉他演奏法与"扒谱 → 教学"闭环
- **标签**：`[Needs Astra/Codex Quota]`
- **目标**：针对实测中 Astra 容易把混响泛音写进音符、把多把吉他混为一轨的痛点，建立"音符/演奏法与 FX 链解耦 + 吉他指板 Profile + 可演奏性 Linter"的完整扒谱与教学闭环。
- **负责目录 / 文件**：
  - `packages/music-ops/`（Guitar Domain Pack）、`packages/mcp/`、`spikes/`
- **验收标准**：
  1. 对真实参考音频分轨后输出带弦/品与演奏法语义标记的 AMR，并自动分离效果器泛音假音与单人不可演奏和弦。
  2. 支持按小节渲染对照音频并生成可跟练的教学注释。
- **验证命令**：
  ```bash
  npm test
  ```

### Workstream 2D — L3 实时音频环形缓冲（"听我刚才弹的"）
- **标签**：`[Keyless / Local Only]`
- **目标**：在 REAPER 内部通过轻量 JSFX 或原生 C++ 扩展（`Audio_RegHardwareHook`）维护最近 N 秒音频环形缓冲，让用户弹完即点"听我刚才弹的"即可获得即时点评或节奏转写。
- **负责目录 / 文件**：
  - `reaper/Effects/CoNote/` 或 `native/`（如引入 C++ 扩展）、`packages/bridge/`
- **验收标准**：
  1. 可按需导出最近 5–30 秒缓冲为单声道 MP3/WAV 并通过 RMS 静音体检。
  2. 常驻开启对 REAPER 播放/录音 CPU 占用可忽略（提供本机实测数据）。
- **验证命令**：
  ```bash
  npm test
  ```

---

## Phase 3 — Ecosystem & Multi-DAW（生态互通与多 DAW 适配）

### Workstream 3A — `.gp`（Guitar Pro）与 MusicXML 导入导出适配器
- **标签**：`[Keyless / Local Only]`
- **目标**：让 CoNote 产出的乐谱（含弦/品、演奏法、鼓谱）能在 Guitar Pro 8 / MuseScore 4 中无缝打开，并支持反向导入供 Agent 讲解与改编。
- **负责目录 / 文件**：
  - `packages/exchange/`（新建，或 `packages/amr/` 适配层）
- **验收标准**：
  1. 端到端往返测试覆盖至少 1 份吉他谱与 1 份鼓谱（保留 BPM、拍号、关键技法与小节对齐）。
  2. 提供在 MuseScore 4 / GP8 打开的实际验证说明。
- **验证命令**：
  ```bash
  npm test
  ```

### Workstream 3B — `DawHostPort` 多 DAW 适配器（Ableton Max for Live / DAWproject）
- **标签**：`[Keyless / Local Only]`
- **目标**：验证核心层与 REAPER 的彻底解耦，实现 `DawHostPort` 接口的开放工程交换（DAWproject）或第二个宿主（Ableton Live via Max for Live）。
- **负责目录 / 文件**：
  - `packages/host-port/`（接口抽离）、`packages/host-dawproject/` 或 `packages/host-ableton/`
- **验收标准**：
  1. CoNote 核心引擎（AMR / Music Ops / Daemon）在切换 `DawHostPort` 实现时零核心代码改动。
  2. 至少跑通工程快照读取与基础 MIDI 写入的自动化测试。
- **验证命令**：
  ```bash
  npm test
  ```

### Workstream 3C — 更多 Domain Packs（Bass / Keys / Guitar / Mixing）
- **标签**：`[Keyless / Local Only]` `[Good First Task]`
- **目标**：复刻 Drum Domain Pack 的插件化模式，为贝斯、键盘和声、吉他编配与基础混音增益分级构建确定性操作库与乐器 Profile。
- **负责目录 / 文件**：
  - `packages/music-ops/`
- **验收标准**：
  1. 每个 Domain Pack 均提供乐器音域/演奏法 Profile、至少 2 项确定性 Layer 0 变换与 Playability Linter 规则，并附单元测试。
- **验证命令**：
  ```bash
  npm test
  ```

### Workstream 3D — 多模型原生音频方言适配（Gemini / 开源音频模型）
- **标签**：`[Needs Astra/Codex Quota]`（或对应目标模型凭证）
- **目标**：在 `@iki/llm-pi-ai-audio` 的 `AudioDialect` 抽象之上扩展非 OpenAI 的原生音频模型（如 Gemini 原生音频、未来开源端到端音频模型），降低对单一供应商的锁定风险（详见 [`docs/llm-strategy.md`](docs/llm-strategy.md)）。
- **负责目录 / 文件**：
  - `iKi` 仓库：`packages/llm-pi-ai-audio/src/dialects/`
  - `CoNote` 仓库：`spikes/`（新增对应方言探针）
- **验收标准**：
  1. 通过统一的 `AudioAttachment` 接口在两种不同音频方言间切换，无需修改 CoNote 上层工具与 UI。
  2. 附上真实或可复现的 `--dry-run` 与实测报告。
- **验证命令**：
  ```bash
  npm test
  ```
