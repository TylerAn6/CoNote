# Contributing to CoNote（人类 + AI Agent 联合共建指南）

欢迎来到 **CoNote**！

CoNote 的初衷源于自学 DTM 的真实痛点：看教程没有工程文件，懂一点乐理却和 DAW 钢琴卷帘之间隔着一道鸿沟；而市面上黑盒式的端到端生成工具（如 Suno）虽然一键出歌，却把创作控制权和成长过程一起拿走了。我们想做的是一个 **DAW 内的 Human-in-the-loop 共创与教学环境（ADE）**——让零基础小白也能无痛起步，并一步步成长为 DTM 专家。

这个项目从第一天起就欢迎你**带着自己的 AI Coding Agent 和/或自己的 GPT-6.3 Astra / Codex Token 额度**一起来共建，而不是一个人闭门造车。

---

## 1. 核心工程文化：Measured, not assumed（实测，而非假设）

在提交任何代码或文档之前，请先认同这三条底线：

1. **拿真实音频与自动化测试说话，不靠"感觉像对"**。
   - 例如：AMR 是否无损，看的是重建工程渲染出的音频是否**逐比特一致**；渲染是否成功，必须过 `ffmpeg volumedetect` 的 **RMS 静音体检**（因为 REAPER 缺失插件时仍会返回退出码 `0`）。
2. **绝不伪造 Live API 实测结果**。
   - 所有依赖外部模型额度的探针（如 `npm run p0:listen`、`npm run p0:listen:codex`）在缺少凭证时必须干净地以 **exit code `2`** 退出并给出清晰指引，绝不允许用 mock 数据冒充真实模型听觉输出。
3. **不破坏既有不变量**。
   - `.rpp` 与 AMR 遵循"未修改的部分逐字节不动"；
   - AI 对工程的每一次写入都必须包裹在单一 REAPER Undo 块中；
   - 发给 iKi 的动态 DAW 状态只能通过增量 `<system_reminder>` 注入，严禁破坏静态 `systemPrompt` 的 KV-cache 前缀；
   - 音频上传严禁使用 FLAC（仅限白名单 `wav / mp3 / m4a / webm / ogg / pcm`）。

---

## 2. 两种最直接的贡献方式

无论你有没有 GPT / Codex 订阅，都能立刻参与核心建设：

### 方式一：无 Key 本地工程贡献（`[Keyless / Local Only]`）
- **适用人群**：熟悉 TypeScript、Lua、REAPER、音乐理论/MIDI 算法、前端/UX 或测试工程的开发者与音乐人。
- **门槛**：只需要本地 **Node >= 24**（涉及 REAPER 桥接或 ReaImGui 面板的工作需要 **REAPER 7.x + ReaImGui**），**完全不需要任何 LLM API Key**。
- **当前高价值认领区**：[`ROADMAP.md`](ROADMAP.md) 中 Phase 1.5 的 Workstream A（`packages/daemon`）、B（Drum Domain Pack `packages/music-ops`）、C（REAPER Bridge 护栏升级）、D（ReaImGui Context Inspector v2）以及 Phase 2/3 大部分工程模块。

### 方式二：Token 赞助实测与基准贡献（`[Needs Astra/Codex Quota]`）
- **适用人群**：持有 **ChatGPT / Codex OAuth 订阅额度** 或 **OpenAI API Key**，愿意赞助少量 token 帮助社区验证真实听觉链路的协作者。
- **当前最高优先级**：运行 Phase 0.5 探针并把真实数据写回 [`docs/p0-findings.md`](docs/p0-findings.md)：
  1. 先执行无网络预检，确认本地载荷构造正确：
     ```bash
     npm run p0:listen:codex -- --dry-run
     ```
  2. 使用自己的本地环境变量或 `~/.iki/agent/auth.json` 运行实测（**不要把任何凭证写进仓库文件或命令行历史中可提交的日志**）：
     ```bash
     # 路径 A：Codex OAuth 订阅额度（自动读取 ~/.iki/agent/auth.json 或 CONOTE_CODEX_TOKEN / CODEX_ACCESS_TOKEN）
     npm run p0:listen:codex -- --transport sse

     # 路径 B：OpenAI API Key（先确保已执行 npm run reaper:install）
     CONOTE_API_KEY=<your-key> npm run p0:listen
     CONOTE_API_KEY=<your-key> npm run p0:listen -- --inline
     ```
  3. **凭证与版权安全红线**：
     - 严禁提交 `~/.iki/agent/auth.json`、`.env`、`CONOTE_API_KEY`、`OPENAI_API_KEY`、`CONOTE_CODEX_TOKEN`、`CODEX_ACCESS_TOKEN`、原始 `Authorization` Header 或个人 Account ID。
     - 提交实测记录时，只附上**合成测试工程**（如脚本自带生成的音频）或你自己拥有完整版权/CC0 授权的音频片段的结果，严禁把受版权保护的商业歌曲原曲提交到仓库。

---

## 3. 如何认领 Roadmap 任务（避免多 Agent 撞车）

因为许多贡献者都会用自己的 AI Coding Agent 并发开发，清晰的认领边界能极大减少无效合并冲突：

1. **查阅 [`ROADMAP.md`](ROADMAP.md)**，选定一个带有清晰目录边界和验收标准的 Workstream。
2. **先看 Issue / PR，再动手**：
   - 如果已有对应 Issue，在下方评论 `Claiming Workstream <编号>` 并简述你的实现计划；
   - 如果还没有 Issue，新建一个标题为 `[Claim] Phase X - Workstream Y: <简述>` 的 Issue。
3. **一次 PR 只做一件事**：
   - 每个 PR 严格限定在单个 Workstream 声明的「负责目录 / 文件」范围内；
   - 如发现跨模块的顺手改进，请单独开 Issue 或拆成独立 PR。

---

## 4. 带着你的 AI Coding Agent 一起写代码

我们非常鼓励你使用 Claude Code、Codex、Antigravity、Cursor 等任意 AI Coding Agent 辅助开发，但必须遵守以下协作约定：

1. **给你的 Agent 喂对上下文**：
   让 Agent 动手前先通读这几份设计真相源，能避免 90% 的架构返工：
   - [`docs/architecture.md`](docs/architecture.md)（总体架构、Control Signals 与 `DawHostPort` 边界）
   - [`docs/interaction-modes.md`](docs/interaction-modes.md)（交互行为矩阵、零黑话 UI、同轨 Take vs 伴随教学轨规则）
   - [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md)（`@iki/llm-pi-ai-audio` 零 fork 插件规格与双通道协议）
   - [`docs/llm-strategy.md`](docs/llm-strategy.md)（三层执行策略与 Token/KV-cache 预算）
   - [`ROADMAP.md`](ROADMAP.md)（你的 Workstream 验收标准）
2. **透明署名，人类负全责**：
   - 在 PR 描述中注明协助你的 Agent / 模型名称（例如 `Assisted by: Codex / GPT-6.3` 或 `Assisted by: Claude`）。
   - **人类作者必须逐行理解、亲自验证并完全拥有提交的每一行代码。** 请勿直接倾倒未经阅读、未跑测试或编造结果的"AI Slop PR"。
3. **诚实汇报验证范围**：
   - 在 PR 中明确列出哪些命令在你本机**真实运行并通过**，哪些部分因为缺少 REAPER 或缺少 API Key 而**未运行/仅走单测 mock**。诚实标注未验证项永远受欢迎，隐瞒或造假会被直接关闭。

---

## 5. 本地开发环境与质量门禁

### 环境要求
- **Node.js >= 24**（零构建依赖，直接使用 Node 原生 TypeScript 支持与 `node --test`）
- **REAPER 7.x** + **ReaImGui**（仅涉及 `reaper/` 脚本、离线渲染或实时桥接时需要）
- **ffmpeg**（用于音频 RMS 静音体检与 MP3/WAV 转码）
- **Lua 5.4 (`luac`)**（用于修改 `reaper/Scripts/CoNote/*.lua` 后的语法校验与桥接 E2E 单测）

### 常用命令与提交前必跑门禁

```bash
# 1. 运行全部单元测试（当前基线：56 项全绿）
npm test

# 2. 涉及 REAPER 脚本或 JSFX 改动时，同步软链并做 Lua 语法检查
npm run reaper:install
luac -p reaper/Scripts/CoNote/*.lua

# 3. 涉及 AMR / RPP / 渲染链路改动时，跑 P0 & P1 实测回归
npm run p0
npm run p1:takes

# 4. 涉及 Codex 音频探针改动时，跑无凭证离线预检
npm run p0:listen:codex -- --dry-run
```

### Commit 与 PR 规范
- 采用 **Conventional Commits**，例如：
  - `feat(music-ops): add deterministic swing and playability linter for drum pack`
  - `fix(bridge): enforce baseHash optimistic lock before apply_midi`
  - `docs(p0): record live Codex SSE input_audio benchmark results`
- PR 描述建议包含四段：**对应 Workstream**、**改动摘要**、**实际运行过的验证命令与结果**、**AI 辅助说明（如有）**。

---

## 6. 仓库边界规范（`CoNote` vs `iKi`）

CoNote 与底层 Agent 框架 [iKi](https://github.com/irorange27/iKi) 保持清晰的单向分层，请勿把代码放错仓库：

| 仓库 | 负责范围 | 具体目录 / 包 |
|---|---|---|
| **CoNote**（本仓库） | 所有 DAW 与音乐领域相关能力 | `packages/amr`、`packages/rpp`、`packages/bridge`、`packages/mcp`、`packages/music-ops`（规划中）、`packages/daemon`（规划中的 `iki daw` 宿主桥接适配）、`reaper/`（Lua / JSFX）、`spikes/`、`docs/` |
| **iKi**（[`irorange27/iKi`](https://github.com/irorange27/iKi)） | 与具体 DAW 无关的通用 Agent Harness 能力 | 会话与压缩引擎、KV-cache 编排、OAuth 认证（`openai-codex`）、以及内部 monorepo 音频插件 `@iki/llm-pi-ai-audio`（`packages/llm-pi-ai-audio`） |
| **上游 `@earendil-works/pi-ai`** | 保持极简，**零 fork、零侵入修改** | 通过其原生 `options.onPayload` 钩子由 `@iki/llm-pi-ai-audio` 扩展音频能力 |

如果你不确定某个改动该落在 `CoNote` 还是 `iKi`，欢迎先开一个 Issue 讨论，我们在合并前把边界对齐清楚。感谢你的加入，一起把 DAW 变成真正懂音乐、会教学的共创伙伴！
