# P1 进展：不靠扩展的最小闭环

`architecture.md` §9 的 P1 需要扩展桥接、`iki daw` 外壳、ReaImGui 面板。这些都要 REAPER 开着跑，不好验证。

所以先做了一条**不依赖扩展**的路：`.rpp` 是纯文本，读它、改它、交给 REAPER 渲染——`snapshot → edit → render` 整条链现在就能跑通。扩展以后把"读文件"换成"读实时状态"，工具语义不用变。

复现：

```bash
npm test                      # 51 项
npm run p1:takes              # 取版本（take）语义实测
npm run conote -- snapshot   spikes/p1/out/demo.rpp
npm run conote -- edit       spikes/p1/out/demo.rpp --patch /tmp/bass.json \
                             --new-track "Bass (AI)" --range 9.1-17.1
npm run conote -- render     spikes/p1/out/demo.conote.rpp --pattern withbass --out spikes/p1/out/r2
```

---

## 做了什么

**`packages/rpp`** — 工程文件读写，原则和 AMR 一样：**不改的东西一个字节都不动**。

- `parse.ts`：行级树，每行保留原文（含缩进、引号、精度）。解析→序列化逐字节还原。
- `project.ts`：语义视图——速度、轨道、item、MIDI take；`.rpp` 的位置是秒，通过速度图换成 tick。
- `edit.ts`：改 item 的 MIDI、加轨道、加 item、改速度和位置。

**`src/cli.ts`** — `snapshot` / `edit` / `render` 三个子命令。`edit --new-track` 会新开一轨再写，不覆盖用户自己的演奏。

### 逐字节还原的实测

真实工程（6 个 Jam 录音工程）+ 合成工程，解析后重新序列化，**与原文件完全一致**。这比"能读"强得多：REAPER 下次保存时不会因为我们的读写而抖动。

### 一个必须踩到的坑

item id 一开始按"每轨内序号"生成，结果两条轨道的第一件 item 都是 `i1`——patch 按 id 定位，撞了就写错地方。现在改成全工程唯一：有 `IID` 用 `IID`（跨会话稳定，对话明天还能接上），没有就用全局计数器，并且都做冲突检查。

---

## 取版本语义：实测而非假设

设计里"take 是版本管理"这条，取决于**REAPER 到底播哪个 take**。没有文档能替代实测。

做法：同一段旋律写成 C2 和 C5 两个版本，分别渲染三个工程，比较解码后的 PCM：

| 工程 | PCM 摘要 | 结论 |
|---|---|---|
| 只有一个 take（C2） | `dfb280e78907` | 基线 |
| 只有一个 take（C5） | `0932eb2be32d` | 基线 |
| 两个 take + `TAKE SEL` | `0932eb2be32d` | 播**最后一个** |
| 两个 take，没有标记 | `0932eb2be32d` | 也是最后一个 |

**结论：REAPER 播最后一个 take，`TAKE SEL` 不是必要条件。**

所以"提案 take"直接成立：追加一个 `<SOURCE MIDI>` 块，新版本立刻可听，旧版本原样保留，用户在 DAW 里切换 take 就是 A/B 对比。这正是架构 §7 要的"我的版本 vs 你的版本"。

---

## P1 验收：给第 9–16 小节写一段贝斯

跑的是架构里写的那条：**"给第 9–16 小节写一段贝斯"，Agent 直接写进轨道。**

16 小节 C–Am–F–G 的工程，用 64 个 patch 操作在 9–16 小节写了一轨八分音符贝斯（带八度跳进和接近音），新开一轨，不碰原有三轨。

验证方式不是"看起来对"，而是分段比对音频：

| 区段 | 原始 vs 写入后 |
|---|---|
| 0–16s（第 1–8 小节） | **逐位相同** |
| 16–32s（第 9–16 小节） | 不同 |

低频（40–120 Hz）能量从 −24.2 dB 升到 −21.7 dB，说明贝斯真的响了。

"前 8 小节一个字节都没动、后 8 小节确实变了"——这同时证明了**编辑的定位是准的**和**编辑的范围是收敛的**。

---

## 已知缺口

**1. `why` 注释写不进工程。**
AMR 里每个音符可以带 `why`（教学用的理由），但 MIDI 没有地方存它。写回 `.rpp` 之后注释就丢了，只有变更日志里还留着。

要持久化，得用 REAPER 的工程扩展状态（`PROJEXTSTATE`）或 item notes。我没有凭记忆猜这套序列化格式——猜错的代价是工程文件损坏，不值得。留到 P2 和界面一起做，那时注释本来就要实时显示。

**2. 音符 id 只在一次快照内稳定。**
MIDI 本身没有音符 id，重新读取时按（tick, 音高）顺序重新编号。所以"对话中断、明天接着改 n41"这种跨会话引用还不行。跨会话能稳定的是 **item id**（有 `IID` 时）。

当前工具循环是"先 snapshot 再 patch"，所以不影响使用；但如果以后要做长时间的增量对话，得把 id 持久化到工程扩展状态里。

**3. 速度图还没读。**
工程里有多个速度点时，`snapshot` 会**明确报错**而不是按单一速度算——因为算错的话，Agent 给出的每个小节号都是错的。单一速度（哪怕工程里有一个冗余的速度点）可以正常读。

**4. 没有和 REAPER 同时编辑的冲突处理。**
现在是"读文件 → 改 → 写文件"。REAPER 开着并且用户也在改的时候，后写的会覆盖先写的。这是扩展桥接要解决的问题，也是 P1 剩余工作的核心。

---

## 补齐：实时扩展桥接 + MCP Server + ReaImGui 面板

为了解决上述"并发编辑冲突 / 无 Undo 块 / 缺 DAW 内界面"三个瓶颈，本轮补齐了 P1 剩余的核心链路：

### 新增

- **`packages/bridge/`**（零依赖 TS）：
  - `protocol.ts`：JSON-RPC 合约 + `liveSnapshotToScore()`（把 REAPER 实时快照直接转换成 AMR `Score`）
  - `mailbox.ts`：`BridgeClient`，基于 `~/.conote/bridge/{inbox,outbox,status.json}` 的原子文件邮箱（write `.tmp` + `rename`），带心跳与超时清理；P2 换 C++ WebSocket 只需替换传输层
  - `audio.ts`：`measureAudio()`（`ffmpeg volumedetect` 静音体检，彻底堵住 P0 发现的"缺插件静音却退出 0"陷阱）+ `encodeForListen()`（单声道 MP3 96k / 无损 WAV）
- **`reaper/Scripts/CoNote/`**（已通过软链同步到 REAPER Scripts 目录）：
  - `CoNote_JSON.lua`：零依赖 Lua 5.4 JSON 编解码
  - `CoNote_Bridge.lua`：在 REAPER 主线程 `defer()` 中处理 `ping` / `project.snapshot` / `project.apply_midi`（支持提案 take、新轨、原生 `Undo_BeginBlock/EndBlock`） / `project.arrange`（含时间轴 marker 评论与走带控制） / `project.fx` / `project.extstate`（`threadId` 绑定） / `project.save_copy`
  - `CoNote.lua`：可停靠的 ReaImGui 面板，打开即自动启动实时桥接；展示工程状态、选区上下文、`iKi Thread ID` 绑定（`SetProjExtState`）、角色切换（Co-Author / Teacher / Critic / Engineer）、快捷 Undo 与提示词队列
- **`packages/mcp/` + `src/mcp.ts` + `.mcp.json`**：
  - 零依赖 MCP stdio server，直接适配 iKi 的 MCP Code Mode（`exposureMode = "code"`）
  - 暴露 7 个粗粒度工具：`daw_status`、`daw_snapshot`、`daw_edit`、`daw_arrange`、`daw_fx`、`daw_render`（带静音体检）、`daw_listen`（直调 Responses API `input_audio`，带静音拦截）
  - 双模式运行：REAPER 里开着 `CoNote.lua` 时自动走实时桥接（带原生 Undo），未开时可传 `projectPath` 退回 `.rpp` 文件模式

### 验证

- `npm test`：**56 项全绿**（含 Node `BridgeClient` ↔ 真实 Lua 5.4 运行的 `CoNote_Bridge.lua` 端到端测试、静音体检测试、MCP stdio 进程及真实 REAPER 渲染测试）
- `luac -p reaper/Scripts/CoNote/*.lua`：全部 Lua 脚本语法校验通过

### 如何在本机启用

1. 在 REAPER 中：`Actions -> Show action list -> New action -> Load ReaScript`，加载 `CoNote/CoNote.lua` 并运行（面板打开即启动实时桥接）。
2. 在 `~/.iki/settings.toml` 中将 `[mcp]` 的 `enabled = true` 打开，iKi 进入 CoNote 目录会自动识别 `.mcp.json` 中的 `conote` 服务。
3. 如需启用 `daw_listen`，导出 `CONOTE_API_KEY`（或 `OPENAI_API_KEY`）即可直调 `gpt-6.3-astra` 原生音频理解。
