# CoNote：REAPER 内的 Agent 原生作曲环境（架构提案 v0）

> 目标不是"再做一个控制 DAW 的 MCP"，而是 **DAW 里的 ADE**：
> REAPER 负责编辑和渲染，iKi 负责 Agent 运行，CoNote 是两者中间的**乐谱级语义层**，外加 DAW 里的对话和评审界面。
>
> **定位（v0.1 修订）**：Agent 是和人**权限对等的共同作者**。它能扒谱、能写、能亲自下场做示范，也能教人。人可以是它的合作者，也可以是它的学生。"听完给建议"只是它众多能力中的一种。

---

## 1. 已核实的事实（直接影响设计）

| 项 | 结论 | 来源 |
|---|---|---|
| 本机环境 | REAPER 7.86 arm64、ReaPack、ReaImGui；Guitar Pro 8、MuseScore 4、Logic Pro；ffmpeg、Node 26、uv。SWS 和 js_ReaScriptAPI **未装** | 本机检查 |
| 已下载的参照项目 | `ReaAssist`（Lua + ReaImGui + 原生 helper dylib，生成 Lua 执行，**没有听觉，也明确不做创作**）、`composers-assistant-REAPER`（Python 神经网络服务做 MIDI 补全，**没有对话和推理**） | `~/Library/Application Support/REAPER/Scripts` |
| REAPER 的无头能力 | 二进制里有 `-renderproject` / `-batchconvert` / `-newinst` / `-nosplash`；API 有 `Audio_RegHardwareHook`、`MIDI_SetAllEvts`、`CreateTakeAudioAccessor`、`TrackFX_GetNamedConfigParm`、`SetProjExtState` | `strings` REAPER 二进制 |
| Astra 的音频输入 | Responses API 用 `input_audio`（先经 Files API 上传，`purpose=user_data`，再引用 `file_id`） | 网页搜索，**未实测** |
| **阻塞点** | iKi 锁定的 pi-ai 是 1.6.0；最新的 1.10.0 里 `ModelInputModality` 仍只有 `"text" \| "image"`，**没有音频 content 类型**，catalog 里 `gpt-6.3-astra` 也只标了 text+image。iKi 的 `pi_adapter.ts`（`packages/llm-pi-ai/src/pi_adapter.ts`，`projectPart` 一带）只会把 `file` part 投影成 image，其他类型直接抛 `PiProjectionError` | 源码和 npm 包检查 |

> [!IMPORTANT]
> **音频目前还进不了 iKi 主循环。** 这是整个项目第一个要解决的技术前提，见 §8 决策 1。

**现有 MCP 为什么低效**（我的判断）：工具粒度太细，一次只做一件事，而且没有状态、没有音频通道、返回原始 JSON。问题出在工具设计上，不在传输协议。CoNote 要修的是这几点。

---

## 2. 总体架构

```mermaid
flowchart LR
  subgraph REAPER["REAPER 进程"]
    UI["CoNote 面板（ReaImGui）<br/>对话 / 提案 / 时间轴评论"]
    EXT["conote 扩展（C++ dylib）<br/>本地 WebSocket JSON-RPC<br/>主线程调度 · 音频监听 · Undo 块"]
    CORE["REAPER 核心<br/>轨道 / item / take / MIDI / FX / 渲染"]
    UI <--> EXT
    EXT <--> CORE
  end
  subgraph IKI["iKi 附属进程（Node 24）"]
    SURF["iki daw 外壳<br/>（与 im / web 同层）"]
    TOOLS["daw 工具包 + ptc 里的 daw SDK"]
    EAR["听觉通道 listen"]
    SESS["~/.iki 会话存储"]
    SURF --> TOOLS --> EAR
    SURF --> SESS
  end
  AUDIO["本地音频工具<br/>分轨 Demucs/RoFormer · 扒谱 basic-pitch · ffmpeg"]
  LLM["GPT-6.3 Astra<br/>Responses API"]
  EXT <-->|"localhost"| SURF
  TOOLS --> AUDIO
  EAR --> LLM
  SURF --> LLM
```

- **iKi 以附属进程运行，不嵌进 REAPER**：REAPER 扩展里没法跑 Node。iKi 的分层规则本来就允许多加一个外层壳（和 `@iki/im`、`@iki/web` 同一层）。
- **线程和工程绑定**：用 `SetProjExtState("CoNote","threadId")` 把 iKi 线程 ID 存进 `.rpp`。重新打开工程，对话就能接上；同一个线程在 CLI、Web 和飞书里也能继续。
- **REAPER 里的每次 AI 写操作都包在一个 Undo 块里**，一次 Cmd+Z 就能撤回整步 AI 操作。

---

## 3. 上下文：三层感知

| 层 | 内容 | 成本 | 何时进入上下文 |
|---|---|---|---|
| L1 符号层 | 速度/调号/拍号/标记、轨道、MIDI 音符、FX 链和参数，用 AMR 文本表示（见下） | 低，且精确 | 常驻。每轮用 `<system_reminder name="daw">` 发送**相对上一轮的增量**，符合 iKi 的 KV-cache 规则 |
| L2 听觉层 | `listen(range, tracks, mode=mix\|stems\|solo)` → 离线渲染 → MP3/WAV → `input_audio` | 高 | Agent 按需调用，或用户点"听一下" |
| L3 实时层 | 扩展通过 `Audio_RegHardwareHook` 维护环形缓冲，用于"听我刚才弹的最后 N 秒" | 中 | 用户点按钮时 |

**AMR（Agent Music Representation）**：一种紧凑、能和 REAPER MIDI item 无损互转的文本表示，每个音符有稳定 ID：

```text
amr 1
ppq 960
tempo 1.1 120 4/4
track 3 "Gtr Clean" · inst=Ample Guitar (tab) · range=E2-D6
item i7 · start=9.1 · len=17.1 · take=t2 · active=1 · next=44
b9 | cc 1 64 127 | n41 E3 1 q v92 s6f0 | n42 B3 2 e v80 s5f2 | n43 G#3 2.480 e v78 s4f1
chords: 9.1 E | 10.1 C#m7 | 11.1 A(add9) | 12.1 B
```

- 位置用小节.拍。`b9` 行内的位置相对该小节（`2` = 第 9 小节第 2 拍，`2.480` = 再往后 480 tick）；行外写绝对位置（`9.2`）。底层换算到工程 tick，会考虑速度和拍号变化，永远是整数，不会累积浮点误差。
- 时值写音乐记号（`w h q e s t`，可加附点），不能整除时才退化成 `432t` 这样的 tick 数——精确优先于好看。
- 吉他音符可以带弦和品（`s6f0`）以及技巧标记（`!bend,slide`）。**演奏法是一等公民**：吉他有推弦、滑音、击弦/勾弦、闷音、泛音、揉弦；弦乐和管乐有各种奏法。Agent 扒谱时推断出的演奏法以语义标记写进 AMR，再由乐器清单翻译成该虚拟乐器实际用的键位切换/CC。没有清单就只能写音高，演奏法在渲染时会丢失。
- 每个 patch 操作可以带一条 `why`（理由），会显示成挂在对应音符或小节上的注释，这是教学的基础（见 §7）。
- **编辑用 patch 操作**（按 ID 增、删、改音符），相当于代码 Agent 的 `apply_patch`。这样修改量最小，也容易做 diff 审阅。
- 同一 tick 内的事件顺序是真实信息，AMR 默认按"note-off、控制器、note-on"推断；推断不出来的位置才写显式的 `-n41` 记号。这样常见情况下文本干净，反常情况下仍然逐字节无损。

> [!NOTE]
> 格式已经在 `packages/amr` 实现并有测试覆盖（30 项），实测能逐字节往返 REAPER MIDI，且用 AMR 重建的工程渲染出**位相同**的音频。见 `docs/p0-findings.md`。

---

## 4. 格式与协议地图

| 类别 | 格式 / 协议 | 在 CoNote 中的角色 |
|---|---|---|
| 符号（数据源） | **REAPER MIDI item**（PPQ 960，存在 RPP 里） | 唯一的数据源，通过 AMR 读写 |
| 符号（交换） | SMF `.mid`、**MusicXML**、Guitar Pro `.gp`（zip 包里是 GPIF XML） | 导入/导出适配器。GP 的读写候选库是 alphaTab（TS，**导出能力待验证**）；兜底方案是走 MusicXML，GP8 能导入 |
| 音频 | WAV/BWF/AIFF（工作格式）、MP3（上传给模型）、FLAC（归档） | 渲染产物和 `listen` 的输入。**注意：模型的 `input_audio` 只接受 wav / mp3 / m4a / webm / ogg / pcm，不收 FLAC** |
| 工程交换 | RPP（纯文本，Agent 可读）、DAWproject（开放格式）、AAF/OMF | RPP 直接用，其他以后再说 |
| 插件 | VST2/VST3/AU/CLAP | 黑盒，**只通过参数和预设控制** |
| 插件 | **JSFX** | 纯文本源码，Agent 能读也能写，是最适合 Agent 的 DSP 格式 |
| 插件 | ARA2 | 插件直接访问片段音频（Melodyne 式），以后再考虑 |
| 控制协议 | OSC、MCU/HUI、REAPER Web Remote | 给人用的控制面，**不作为 Agent 通道** |

**结论**：Agent 只需要原生掌握两样东西，**REAPER MIDI（通过 AMR）和音频文件**。其余格式都是导入/导出适配器。

---

## 5. Agent 怎么操作轨道和插件：工具设计

原则是：**工具少而粗，配合 Code Mode；默认写进提案 take；每次写操作是一个 Undo 块。**

| 工具 | 作用 |
|---|---|
| `daw.snapshot(scope)` | 返回 AMR（工程 / 轨道 / 选区） |
| `daw.listen(spec)` | 渲染指定片段并送进上下文（L2） |
| `daw.edit(patch)` | 对 MIDI 应用 patch，**默认写到新 take**（作为提案） |
| `daw.arrange(ops)` | 轨道、item、标记、速度、路由 |
| `daw.fx(ops)` | 列出/添加 FX，读写参数（返回带单位的格式化值），切换预设 |
| `daw.render(spec)` | 导出 stems 或混音文件 |
| `daw.comment(time, text)` | 在时间轴上留评论 |
| `audio.separate` / `audio.transcribe` | 本地分轨和扒谱提示（uv 管理的 Python 工具） |
| `daw.lua(code)` | 兜底的逃生口（需要审批） |

- **效率的关键**：同一套 API 也以 `daw` 对象的形式暴露给 iKi 的 `ptc`（TS 脚本编排）。模型一轮里写一段脚本，就能批量完成"遍历所有轨道、调整、渲染"，不用几十次往返调用。
- **当前状态**：`snapshot` / `edit` / `render` 已经以 `conote` 命令行的形式可用（读写 `.rpp` 而不是实时状态），`edit` 默认写进新 take。`listen` / `transcribe` / `fx` / `arrange` / `comment` 还没有。
- **插件清单（manifest）**：通过 `TrackFX_GetParamName` / `GetFormattedParamValue` 自动探测参数，用采样把参数映射到人能读的单位，按插件 ID 缓存。关键乐器另外维护人工清单：音域、键位切换、CC 含义、鼓映射（可以复用 REAPER 的 MIDINoteNames）。

---

## 6. 渲染：让 Agent 能方便地把音符变成声音

- **不替换虚拟乐器，REAPER 的引擎就是渲染器。** 对 Agent 友好的意思是：渲染就是一次函数调用（`render(spec) → file`），而且离线渲染比实时快。
- 两种渲染模式：
  - **会话内渲染**：直接用当前状态，最快，但会短暂占用 UI。
  - **影子实例渲染**：先存一份临时 `.rpp`，再在后台运行 `REAPER -newinst -nosplash -renderproject tmp.rpp`，不打扰用户。**已验证**（macOS）：不弹窗，两个实例可以同时渲染，输出与串行渲染逐位相同。仍未验证的是带 Pace / Kontakt 这类授权插件的工程。
- **成本实测**：固定成本约 1.1s/次（启动 + 载工程），边际成本约 14ms/小节（约 140x 实时）。渲染本身几乎免费，贵的是把 REAPER 叫起来——所以短片段反复渲染的瓶颈是启动成本，这支持"会话内渲染优先、影子实例兜底"的顺序。
- **草稿渲染兜底**：用 ReaSynth/ReaSamplOmatic 或 GM 音色库，做出便宜、结果确定的草稿音频，供 Agent 快速自检。目前用 `reaper/Effects/CoNote/conote_draft_synth.jsfx`（纯 JSFX，无第三方依赖）。
- **闭环**：写 → 渲染 → 听 → 评价 → 修改。它的作用相当于代码 Agent 跑测试。即使模型的听觉很强，这个验证环也要保留。
- **渲染失败会伪装成成功**：插件缺失时 REAPER 仍然退出码 0、文件照常生成，只是内容静音。所以渲染后必须做音频体检（RMS 之类的下限），静音要当成错误处理，绝不能把一段静音送去给模型"听"。

---

## 7. 人和 AI 在 DAW 里怎么交流

Agent 和人一样直接在轨道上写。**take 的作用是版本管理，不是权限限制**：同一个 item 上并排放着"你的版本"和"Agent 的版本"，切换就能对比，这本身就是最好的教学材料。

> [!NOTE]
> 已实测（`npm run p1:takes`）：REAPER 播放 item 上的**最后一个** take，`TAKE SEL` 不是必要条件。所以"追加一个 take 作为提案"立刻可听、旧版本原样保留，切换 take 就是 A/B 对比。

| 角色 | 写工程 | 典型场景 |
|---|---|---|
| **共同作者** | 能，和人对等 | "贝斯你来写" / "把副歌重新配和声"，写进新 take 或新轨 |
| **扒谱员** | 能 | 分轨 → 每轨扒成 MIDI，带演奏法，并整理成单人能演奏的声部 |
| **示范者 / 老师** | 能（写示范 take） | 人不满意时，Agent 下场演示"可以做成这样"，并逐步讲解 |
| **评论者 / 听众** | 不改 | 在时间轴上留带时间锚点的评论 |
| **工程师** | 能 | 路由、命名、增益分级、FX 设置 |

**教学方式（这是 CoNote 和其他 DAW AI 最大的区别）：**
- **分步演示**：Agent 的一次修改是一串带理由的 patch 步骤。人可以像调试器单步那样前进或后退。每一步都会在 REAPER 里实际显示出来，并循环播放相关小节，同时显示该步的理由（和声功能、声部进行、演奏法为什么这样选）。
- **我的版本 vs 你的版本**：同一个 item 上放两个 take，按音符做 diff 高亮，每个差异都附有解释。
- **练习闭环**：Agent 出题（例如"给 17–24 小节写一条对位旋律"）→ 人自己写 → Agent 听并按音符点评 → Agent 给出自己的答案 take → 两者对比。
- **扒谱教学**：给一首参考曲，Agent 扒出某个声部并标注演奏法，人跟着学；也可以人先扒，Agent 再批改。

通用交互：
- **选区自动作为上下文**：选中的音符、item 或时间范围会自动附带给 AI。
- "听我刚弹的"按钮。
- 每次 AI 操作对应一个 Undo 点。
- 注释挂在音符和小节上，不只出现在聊天里。

---

## 8. 需要你决定的问题

1. **音频怎么进 iKi**
   - (a) 先在 iKi 里做 `listen` 子调用：直接请求 Responses API 并带上 `input_audio`，把听到的内容以文本形式返回主循环。**快，不用改 pi-ai。**
   - (b) 给 pi-ai 提 PR 或 fork，增加 audio content，并在 openai-responses 里映射成 `input_audio`。这是长期正解，主模型能直接"听"。
   - 建议：**先 (a)，同时推进 (b)。**
   - ✅ 已定（v0.1）：受限于 pi-ai 的支持速度，先走 (a)。`listen` 和 `transcribe` 这类需要听音频的工具都在 iKi 工具内部直接调用 Responses API，结果以 AMR 文本和说明的形式返回主循环。等 pi-ai 支持音频后，再改成主模型直接听。
2. **工具传输层**
   - P1 直接复用 iKi 现成的 MCP Code Mode 加 `ptc`（iKi 的 harness 不用改，CoNote 自带一个 stdio 服务）。
   - 或者一开始就在 iKi 里做原生 `daw` 工具包。
   - 我的看法：你遇到的 MCP 低效来自工具设计，用 Code Mode 和粗粒度 API 就能解决。用户在界面上感知不到 MCP 这一层。
3. **DAW 内的界面**
   - ReaImGui：原生感强，最快，但富文本弱。
   - 扩展内嵌 WebView，复用 iKi Web 前端：界面能力强，但要先验证在 macOS 上 REAPER 的 docker 里嵌 WKWebView 是否可行。
4. **P0 的进程间通信**：能否接受 Lua + 文件邮箱的临时方案来快速验证闭环，还是一开始就写 C++ 扩展？
5. **代码放哪里**：建议 DAW 相关代码全部放在 CoNote（扩展、Lua、TS 工具、AMR），iKi 只增加通用能力（音频 content、`iki daw` 外壳）。

---

## 9. 分阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0 风险验证** | ① 渲染一段音频（mp3/wav），直接调用 Astra 的 `input_audio` ② AMR 和 REAPER MIDI 的无损往返 ③ 脚本触发离线渲染的速度，以及影子实例是否可行 | ② 已通过：249 音符 / 43 个控制器逐字节往返，AMR 重建的工程渲染出位相同音频。③ 已通过：固定 1.1s + 14ms/小节，影子实例并发安全。① 探针已就绪，**缺 API key 未实测**。见 `docs/p0-findings.md` |
| **P1 最小闭环（写和扒）** | conote 扩展桥接、`iki daw` 外壳、snapshot/edit/listen/render、`transcribe`（分轨 → 带演奏法的 MIDI）、ReaImGui 对话面板、线程与工程绑定 | ① "给第 9–16 小节写一段贝斯"，Agent 直接写进轨道 ② 拖进一段参考音频，Agent 扒出吉他声部（带弦和品），渲染出来与原声对比 |
| **P1 进行中** | 已完成不依赖扩展的那一半：`.rpp` 读写（逐字节还原）、AMR 快照、patch 写回、`conote snapshot/edit/render`、提案 take 语义实测 | ① 已通过：64 个 patch 写出 9–16 小节贝斯，前 8 小节音频逐位不变、后 8 小节改变 ② 未做。见 `docs/p1-notes.md` |
| **P2 示范和教学** | 带理由的 patch 和分步演示、我的版本 vs 你的版本的 diff、练习闭环、时间轴评论、乐器清单（演奏法到键位切换的映射）、L3 实时监听 | 人写一段不满意的旋律，Agent 给出示范 take，并能逐步讲清楚每处改动 |
| **P3 生态和原生音频** | GP / MusicXML 导入导出、pi-ai 原生音频（主模型直接听）、更多乐器清单 | 扒出的谱能在 GP8 里打开；主循环不再依赖 `listen` 中转 |
