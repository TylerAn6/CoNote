# CoNote

简体中文 | [English](README.md)

运行在 DAW 内部的 Agent 原生、Human-in-the-loop **音乐共创与教学环境（ADE）**（REAPER v1），由 [iKi](https://github.com/irorange27/iKi) Agent 框架与原生音频大模型（GPT-6.3 Astra）驱动。

> **不是 Suno，也不是又一个"戳一戳 DAW"的薄层 MCP。**
> REAPER 负责编辑与渲染，iKi 负责运行 Agent 循环，CoNote 是夹在两者之间的**乐谱级语义与控制信号层**，外加一个零黑话、原生融入 REAPER 的对话与评审检视面板。

---

## 为什么做 CoNote？

GPT-6.3 Astra 在原生音频理解与扒谱上的突破，标志着 DAW 迎来了**从 IDE 走向 ADE 的转折点**。但当前市面上的 AI 音乐工具大多停留在两个极端：

1. **黑盒端到端生成（如 Suno）**：一键出整曲，但拿走了人类的创作控制权、精细修改空间和音乐成长本身。
2. **薄层 DAW MCP**：工具粒度过细（一次调用只改一个参数）、没有持久化音乐状态、没有听觉通道，只吐原始 JSON。

**CoNote 选择第三条路：做 DAW 里的 Human-in-the-loop 共同作者与老师。**

- **完整掌控创作权**：选中 4 个小节、一条轨道，或在钢琴卷帘里框选几个音符。Agent 的修改默认落为无损的**提案 Take（同轨 A/B 对比）**或并排的**伴随教学轨（Companion Teacher Track）**，且每一次写入都包裹在**单一 Undo 块**里（一次 `Cmd+Z` 完整撤回）。
- **源自自学 DTM 的真实痛点**：看视频教程没有工程文件，学了一堆乐理却和 DAW 钢琴卷帘之间隔着一道鸿沟。CoNote 的每次修改都支持音符级 `why` 理由与分步演示播放，让 AI 既能当搭档，也能当老师。
- **从零基础小白到 DTM 高手**：我们的目标是，哪怕是对 AI 和 DAW 一无所知的初学者，打开 REAPER 也能一键加载可发声的起步工程，用自然音乐语言轻松共创，并在协作中一步步成长为 DTM 专家。

---

## 设计概览

- **通用控制信号引擎 + 可插拔 Domain Packs**
  CoNote 底层操作的是通用的 DAW 控制信号——**音符（Notes）、连续控制器/自动化（CC/Automation）、轨道/FX/路由拓扑（Topology）与音频反馈（Audio Feedback）**，因此**不绑定特定音源，可驱动你已有的任意虚拟乐器**。具体乐器与风格知识沉淀在可插拔的 **Domain Packs** 中，而非硬编码特例。
  - **v1 旗舰首发场景 —— 鼓组 Domain Pack**：我们在实测评测中发现，GPT-6.3 Astra 对复杂节奏的识别敏锐度极高，而在高混响/多乐器混杂时容易把效果器泛音写进音符或合并声部。选择鼓组作为 v1 旗舰闭环，既能发挥 Astra 最强的节奏优势，也把"音符与 FX 解耦 + 乐器 Profile + 0-token 确定性变换（`quantize`/`swing`/`humanize`）+ 可演奏性 Linter"跑成标准样板。
- **无损 AMR + 三层上下文感知**
  - **L1 符号层（[AMR](docs/architecture.md)）**：紧凑、带稳定音符 ID、与 REAPER MIDI 逐字节无损互转的文本表示，以增量 `<system_reminder>` 注入以保护 KV-cache 命中率。
  - **L2 听觉层（`listen`）**：局部离线渲染 + 强制 RMS 静音体检 → 原生音频（白名单 `wav`/`mp3`/`m4a`/`webm`/`ogg`/`pcm`，**严禁 FLAC**）直传模型。
  - **L3 实时层（规划中）**：音频环形缓冲，用于"听我刚才弹的"。
- **零黑话的原生 REAPER 上下文检视器**
  轻量 ReaImGui 面板通过 `GetThemeColor` 与 REAPER 原生主题无缝融合，主界面不暴露 `threadId`、`MCP`、`AMR`、`RPC` 等 AI 研发术语（全部折叠进 Diagnostics 抽屉），配合选区锁定、并发乐观锁等四层安全护栏。
- **双通道 GPT-6.3 Astra 音频插件（`@iki/llm-pi-ai-audio`）**
  位于 [iKi](https://github.com/irorange27/iKi) 内部 monorepo 的轻量插件，直接基于 `@earendil-works/pi-ai` 原生 `onPayload` 钩子扩展（**零 fork、零侵入上游 PiAI**），同时支持：
  - **ChatGPT / Codex OAuth 订阅额度**（`openai-codex-responses`，走内联 `audio_url` + SSE 传输），以及
  - **OpenAI API Key**（`openai-responses`，支持内联 `audio_url` 与 Files API `file_id`）。
- **核心与宿主解耦（`DawHostPort`）**
  核心音乐语义层通过 `DawHostPort` 与宿主解耦。**REAPER** 是 v1 参考宿主（纯文本 `.rpp`、完备脚本 API、~140 倍实时离线影子渲染），同时在 Phase 3 为 Ableton Max for Live 与 DAWproject 开放格式留好扩展接口。

---

## 实测，而非假设

设计中所有可能踩坑的环节都先跑真实渲染和自动化测试验证。完整记录见 [`docs/p0-findings.md`](docs/p0-findings.md) 与 [`docs/p1-notes.md`](docs/p1-notes.md)。

| 问题 | 状态 | 实测结论 |
|---|---|---|
| 核心模块与 Bridge ↔ Lua 端到端是否跑通？ | **已验证** | **56 项单元与 E2E 测试全绿**（`npm test`：AMR、RPP、Bridge ↔ 真实 Lua 5.4、RMS 静音体检、MCP stdio、REAPER 渲染） |
| AMR 能否与 REAPER MIDI 无损互转？ | **已验证** | **能** —— 249 个音符 + 43 个控制器事件逐字节一致；仅凭 AMR 文本重建的工程渲染出的音频**逐比特一致** |
| 离线渲染是否足够快、足够稳以支撑 Agent 闭环？ | **已验证** | **能** —— 固定启动 ~1.1s + 边际 ~14ms/小节（约 140 倍实时）；macOS 并发影子实例不弹窗且输出逐位相同；RMS 体检拦截缺插件静音假成功 |
| 提案 Take 作为 A/B 版本控制是否成立？ | **已验证** | **成立**（`npm run p1:takes`）—— REAPER 播最后一个 take（不依赖 `TAKE SEL`）；64 条 patch 写 9–16 小节贝斯，前 8 小节逐位不变、后 8 小节生效 |
| 渲染音频能否经 API Key / Codex OAuth 进入 GPT-6.3 Astra？ | **Help Wanted!** | **探针已就绪，待实测** —— `npm run p0:listen`（API Key）与 `npm run p0:listen:codex`（Codex OAuth）均已就绪（无凭证时以退出码 `2` 干净退出，绝不造假）。维护者目前暂无 GPT/Codex 订阅——**这是当前最需要社区支援的头号任务！** |

---

## 一起共建 CoNote（欢迎自带 AI Agent 和/或 Token 额度！）

CoNote 从一开始就面向开源社区开放共建，欢迎音乐人、DAW 玩家和开发者带着自己的 AI Coding Agent 一起把这件事做成：

- **没有 GPT / Codex 订阅？完全不影响参与！** Phase 1.5 绝大部分工作都带有 `[Keyless / Local Only]` 标签——只要本地有 Node >= 24（和可选 REAPER 7.x），就能直接认领鼓组 Domain Pack（`packages/music-ops`）、`packages/daemon`、REAPER Bridge 护栏升级或 ReaImGui Context Inspector v2。
- **手头有 ChatGPT / Codex 订阅或 OpenAI API Key？** 跑通 Phase 0.5 的实网音频探针（`npm run p0:listen:codex` / `npm run p0:listen`），把真实数据记录回 [`docs/p0-findings.md`](docs/p0-findings.md)，是目前杠杆率最高的贡献！

立刻出发：
- 在 **[`ROADMAP.md`](ROADMAP.md)** 认领边界清晰的模块化 Workstream
- 在 **[`CONTRIBUTING.md`](CONTRIBUTING.md)** 查看人类 + AI Agent 联合协作与实测规范

---

## 文档导航

| 文档 | 内容说明 |
|---|---|
| [`ROADMAP.md`](ROADMAP.md) | 分阶段路线图（Phase 0.5 → 3）：认领标签、负责目录、验收标准与验证命令 |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | 实测文化、任务认领流程、自带 AI Agent 协作规范、凭证安全与 `CoNote` / `iKi` 仓库边界 |
| [`docs/architecture.md`](docs/architecture.md) | 总体架构（v0.2）：Control Signals、Domain Packs、`DawHostPort`、四层护栏、AMR 与渲染闭环 |
| [`docs/interaction-modes.md`](docs/interaction-modes.md) | DAW 交互行为矩阵：同轨 Proposal Take vs 伴随教学轨、面板四态与零黑话 UX 规范 |
| [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md) | iKi 内部插件 `@iki/llm-pi-ai-audio` 工程规格（零 fork PiAI、Codex SSE 内联 + API Key Files API） |
| [`docs/llm-strategy.md`](docs/llm-strategy.md) | 模型与 Token 策略：三层执行分层（Layer 0 本地 0-token 变换 → 轻量文本 → Astra 原生音频）、KV-cache 与历史音频脱水 |
| [`docs/p0-findings.md`](docs/p0-findings.md) | P0 实测记录（AMR 逐比特音频一致、渲染延迟、影子实例并发、缺插件静音陷阱） |
| [`docs/p1-notes.md`](docs/p1-notes.md) | P1 进展与验证（`.rpp` 逐字节往返、Take 语义实测、实时 Lua 桥接、MCP Server） |

---

## 仓库结构

```text
packages/amr/      AMR ⇄ REAPER MIDI 无损编解码与测试
packages/rpp/      .rpp 逐字节解析 / 序列化 / 编辑
packages/bridge/   本地原子文件邮箱桥接、JSON-RPC 协议与 RMS 静音体检
packages/mcp/      零依赖 stdio MCP 服务器（7 个粗粒度 daw_* 工具）
reaper/            REAPER Lua 脚本（CoNote.lua、CoNote_Bridge.lua）与草稿合成器 JSFX
spikes/            P0/P1 实测探针（amr_roundtrip、render_speed、listen、listen_codex、takes）
src/               CLI 入口（src/cli.ts、src/mcp.ts）
scripts/           REAPER 资源目录软链接安装脚本
docs/              架构提案、交互矩阵、PiAI 音频插件规格、模型策略与实测记录
```

*Phase 1.5 规划新增包（可在 [`ROADMAP.md`](ROADMAP.md) 直接认领）：`packages/daemon`（`iki daw` 宿主外壳）与 `packages/music-ops`（鼓组 Domain Pack 与确定性音乐变换）。*

---

## 快速开始与开发

需要 **Node.js >= 24**；涉及实时 DAW 桥接、面板或渲染需要 **REAPER 7.x**（+ ReaImGui）与 **ffmpeg**。

```bash
# 运行全部单元与 Bridge ↔ Lua 5.4 端到端测试（56 项）
npm test

# 将 reaper/ 下的脚本与 JSFX 软链接到 REAPER 资源目录
npm run reaper:install

# 以无损 AMR 文本查看任意 .rpp 工程
npm run conote -- snapshot <project.rpp>

# 无凭证离线校验 Codex OAuth 音频探针请求载荷
npm run p0:listen:codex -- --dry-run

# [Help Wanted] 使用自己的额度运行 GPT-6.3 Astra 实网听觉探针：
npm run p0:listen:codex -- --transport sse         # ChatGPT/Codex OAuth 订阅额度
CONOTE_API_KEY=<key> npm run p0:listen             # OpenAI API Key（Files API / --inline）
```
