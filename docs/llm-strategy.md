# CoNote LLM 与 Token 成本策略

> **核心定位**：CoNote 是一个高频交互、同时处理符号（AMR/MIDI）与声音（WAV/MP3）的 DAW 共同作者环境。如果把所有任务都塞给单一旗舰多模态模型，成本与延迟会迅速失控。本文定义 CoNote 的**模型选型锚点、双轨接入路径、三层执行分层、Token/KV-Cache 预算纪律、多模型可移植性**，以及**社区贡献者实网验证与凭据卫生规范**。

---

## 1. 为什么以 GPT-6.3 Astra 作为听觉与作曲锚点

### 实测证据（7 曲多风格 MP3→GTP 扒谱评测）

根据《GPT-6.3-Astra 扒谱能力的简单评测》（见本地评测记录）对 7 首节奏与配器跨度极大的曲目实测，GPT-6.3 Astra 原生音频模态展现出与前代文本/视觉模型本质不同的能力边界：

| 评测曲目 | 风格与声学特征 | GPT-6.3 Astra 实测表现 | 对 CoNote 设计的直接启示 |
|---|---|---|---|
| Nik Bärtsch's Ronin《Modul 48》 | 极简律动、节奏极复杂、声部干净 | **几乎一音不差抠出**，节奏识别极佳，自带正确演奏技法 | 只要声部清晰，Astra 可直出人类可演奏乐谱；**先分轨/独奏再听**收益巨大 |
| LAVAOXSEA《碎星如钻》 | 电吉他主体，频繁切换过载/混响/Fuzz/Reverse | 为逼近 Reverse 混响声学效果，会直接写进泛音音符（RLVR 声学还原倾向） | 需在 Prompt 中明确区分**演奏音符 vs 效果器尾音**，并结合 DAW 干声/湿声对比 |
| Tigran Hamasyan《Prelude For All Seekers》 | 高混响钢琴 + 合成器 + 强低频贝斯混合 | 低频与混响搅在一起时开始脑补泛音，部分和弦不准 | 避免把高混响整混直接塞进模型，优先监听分轨或干轨 |
| 上原广美《Time's Up》 | 结尾出现 Prompt 未提示的合成器 pad 轰鸣 | 仅给出大致音高，时长不准 | 必须把 **DAW 轨道表与乐器清单** 作为 L1 上下文一并喂给模型 |
| naan《last-exit》 | 后摇滚，含未提示的钟琴、小号等小众配器 | 未提及的小众乐器识别失准，引发整曲识别坍塌 | 扒谱前注入明确配器先验，小众乐器需人类确认提示 |
| 宵夜 Mpa《脉》 | 数学摇滚，复杂节奏、多把同种乐器 | 未提示“多把同乐器”时将多轨并入单轨，导致不可演奏 | Prompt 需显式加入**单人可演奏性约束**与声部拆轨指令 |
| ハイスイノナサ《平热の街》 | 副歌 1 存在钢琴 riff loop + 和弦叠加 | 缺乏“loop 叠加”先验，漏写同期钢琴和弦 | 需要人类与 Agent 在提案 Take 上迭代修补，而非一次盲信直出 |

同时，前期用视觉模型（DeepSeek-V41-Flash）直接读取 TAB 谱截图的实验已经证伪——视觉编码器难以稳定区分密集六线谱弦线。而 GPT-6.3 Astra 在 Codex 中的实际工作流（**调用 stems 分轨 → 听音频转写 → 渲染试听 → 与原轨对比修正**）与人类乐手完全同构，这正是 CoNote 「写 → 渲染 → 听 → 评 → 改」闭环的理论基础。

**结论**：GPT-6.3 Astra 是当前最适合作为 CoNote **L2 听觉与作曲锚点**的模型；但它的精度上限取决于**输入音频清晰度（分轨/独奏切片）**与**L1 符号/配器上下文**，这恰好是 CoNote + REAPER 的主场。

---

## 2. 双轨接入：Codex OAuth 订阅额度 + OpenAI API Key

为兼顾独立音乐人/开发者的试玩门槛与团队/批处理的弹性吞吐，CoNote 通过 `@iki/llm-pi-ai-audio`（规格见 [pi-ai-audio-plugin.md](./pi-ai-audio-plugin.md)）提供完全透明的双轨接入：

### Track A：Codex OAuth 订阅轨（创作者主力推荐）

- **认证复用**：直接调用 iKi 既有的 `loginProvider('openai-codex', { authType: 'oauth' })` 与 `resolveOAuthApiKey('openai-codex')`，凭据存储在 `~/.iki/agent/auth.json`（带异步文件锁安全轮换 refresh token）。
- **经济性**：用户直接复用已有的 ChatGPT / Codex 订阅额度，无需另开 Platform 账单或预充 API 余额。
- **技术适配（由插件自动屏蔽）**：
  - 端点 `https://chatgpt.com/backend-api/codex/responses` 无 `/v1/files` 接口 → 自动内联 `audio_url: "data:audio/mpeg;base64,..."`；
  - 含音频请求自动切换 `transport: "sse"`，规避 WebSocket 单帧超限（`code 1009`）并启用 `content-encoding: zstd` 压缩；
  - 本地 Model Capability Override 补齐 `gpt-6.3-astra`（PiAI `1.9.1` 的 `openai-codex.json` 仅至 `gpt-6.2-astra`）。

### Track B：OpenAI API Key 轨（重度批量 / 团队 / CI）

- **认证**：`CONOTE_API_KEY` / `OPENAI_API_KEY`（`sk-...`）直连 `https://api.openai.com/v1/responses`。
- **优势**：不受订阅滚动窗口限流；支持 Files API（`POST /v1/files`，`purpose=user_data`）配合 SHA-256 缓存，适合长参考音频反复比对与团队共享配额。
- **载荷策略**：单段 `<= 30s` 默认内联减少一次网络往返；`> 30s` 或跨轮复用的参考轨走 `file_id` 缓存。

---

## 3. 三层执行架构（3-Tier Execution Strategy）

CoNote 坚持一条铁律：**能用确定性代码算的绝不调模型，能用便宜文本模型干的绝不占旗舰音频额度。**

```mermaid
flowchart LR
  REQ["用户意图 / DAW 事件"] --> L0{"Layer 0<br/>本地确定性 TS / DSP?<br/>(0 Token)"}
  L0 -->|"是"| RUN0["packages/amr · rpp · bridge<br/>移调/量化/力度/渲染/RMS体检/Demucs分轨"]
  L0 -->|"否: 需要语义理解"| L1{"Layer 1<br/>纯文本/轻量路由足够?<br/>(低价高速模型)"}
  L1 -->|"是"| RUN1["gpt-6-luna / gpt-6.1-terra / DeepSeek 等<br/>路由分类 · 标题摘要 · 音频脱水摘要 · 简单AMR批改"]
  L1 -->|"否: 涉及听觉/律动/高级作曲教学"| RUN2["Layer 2: GPT-6.3 Astra (原生音频)<br/>主循环直听 (<=30s) + Sidecar 精扒谱"]
```

### Layer 0：确定性本地 TypeScript 与音频工具（0 Token）

- **符号层确定性变换**：AMR 读写与逐字节往返、移调（transpose）、音阶吸附、网格量化/微移、力度曲线缩放与 humanize、和弦转位检查、RPP 提案 Take 写入与 Undo 块封装。
- **音频与渲染基础设施**：REAPER 会话内/影子实例离线渲染（固定 ~1.1s + 14ms/小节）、ffmpeg 切片与单声道 MP3 96k 编码、`measureAudio()` RMS/峰值静音体检、本地 Demucs / RoFormer 分轨、`basic-pitch` 初始音高草稿。
- **Code Mode（`ptc`）放大效应**：批量跨轨道操作（如"把 12 个轨道第 9–24 小节全部降半音并检查音域越界"）由模型输出一段调用 `daw` SDK 的 TS 脚本，在本地一次性执行，避免几十轮 LLM 往返。

### Layer 1：低价高速文本模型（辅助与路由）

参考 PiAI catalog 标价，`gpt-6-luna` 仅约 `$0.10 / 1M input`、`$0.50 / 1M output`（成本不到旗舰模型的 1/80），适合承担所有不依赖听觉的轻量认知工作：

- 会话标题与提案 Take 命名、时间轴评论润色；
- 意图前置路由（判断是否需要触发 `daw_render` + `listen`）；
- 旧轮次音频在 compaction 边界脱水时的精炼文本摘要生成；
- 明确的纯符号机械修改（用户已明确给出音名、小节和节奏，不涉及审美听感判断）；
- MCP / AMR patch 参数校验失败后的结构化纠错。

### Layer 2：GPT-6.3 Astra 原生音频旗舰（听觉与共同创作）

把宝贵的旗舰 token / Codex 订阅额度全部集中在**不可替代的音乐智能**上：

- **主循环直听**：听当前 4–16 小节（`<= 30s`）渲染片段，对用户演奏或 AI 提案 Take 做律动、声部均衡、音色融合度与和声进行评判；
- **作曲与示范**：编写有音乐性的贝斯线、对位旋律、鼓组加花与吉他声部（含弦品和演奏法标记），产出带 `why` 理由的分步教学 patch；
- **Sidecar 精扒谱**：在独立工具上下文里结合本地 stems 分轨与反复渲染试听，输出单人可演奏的高精度 AMR / MIDI。

### 任务路由对照表

| 任务示例 | 目标层级 | 音频通道 | 预期 Token 成本 |
|---|---|---|---|
| "把第 9–16 小节贝斯整体升高八度" | Layer 0（本地 TS）或 Layer 1 | 无 | 0 ~ 极低 |
| 渲染后检查是否因缺插件变成静音 | Layer 0（`measureAudio`） | 无 | 0 |
| 给本次对话起标题 / 压缩旧音频为摘要桩 | Layer 1（`gpt-6-luna` 等） | 无 | <$0.001 |
| "听一下第 9–16 小节我的版本和你的提案 Take 哪个律动更稳" | Layer 2（GPT-6.3 Astra） | 主循环直听（两段各 ~16s） | ~640 计费音频 input tokens + 缓存命中文本前缀 |
| "把我刚弹的 8 小节吉他听一下，哪里拍子抢了，示范一版给我" | Layer 2（GPT-6.3 Astra） | 主循环直听（~16s） | ~320 计费音频 input tokens + AMR patch 输出 |
| "把这首 4 分钟参考曲的电吉他与贝斯全曲扒成可演奏谱" | Layer 0（分轨）+ Layer 2（Sidecar） | Sidecar 隔离通道 | 仅结构化 AMR 回主循环，主上下文不膨胀 |

---

## 4. 成本核算与 KV-Cache 预算控制

### 音频计量与硬边界

| 参数 | 数值 / 规则 | 工程落地 |
|---|---|---|
| 上下文音频占比 | ~600 tokens / 分钟 | 16 秒片段 ≈ 160 上下文 tokens |
| API 音频计费基准 | 1,200 input tokens / 分钟 | 16 秒片段 ≈ 320 计费 input tokens（按 $8/1M input 估算仅约 $0.0026/次） |
| 推荐交互切片上限 | `<= 30s` | 音频插件默认告警阈值，工具参数 `durationSec` 引导 `<= 30` |
| 单段硬上限 | 20 分钟（1,200s） | 超过直接拒绝，强制切段 |
| 单次请求解码总上限 | 64 MiB | 插件累计 `decodedBytes`，超限拒绝 |
| 编码格式白名单 | `wav / mp3 / m4a / webm / ogg / pcm` | 默认单声道 24kHz MP3 96k；**严禁 FLAC** |
| 静音熔断 | `maxVolumeDb <= -75 dB` | `measureAudio()` 硬拦截，杜绝静音烧额度 |

### KV-Cache 保护四大纪律

在多轮 DAW 协作中，**文本前缀缓存命中率**往往比单次音频 token 更决定总账单：

1. **前缀静态化**：System prompt、工具定义、当前工程的乐器清单放于对话最前端，不随轮次抖动。
2. **DAW 状态增量注入**：每轮工程变更仅通过 `<system_reminder name="daw">` 传递相对上一轮的 AMR diff，避免每轮重发整份乐谱破坏缓存前缀。
3. **边界脱水而非逐轮改写**：活跃上下文保留**当前轮 + 上 1 轮**原始音频；旧音频**只在 compaction 边界或显式 window 切换点**脱水为文本桩。这样在两次 compaction 之间，历史消息序列逐字节稳定，OpenAI / Codex `prompt_cache_key`（绑定工程 `threadId`）可维持高命中率（`cacheRead` 价格通常仅为原价的 5%–10%）。
4. **重听走 Sidecar**：整曲多轨扒谱若直接塞进主对话，既会撑爆 64 MiB 解码上限，又会迫使主对话提前触发 compaction 毁掉 KV-cache。交给 Sidecar 子代理可把主对话保持在轻盈的高缓存命中区间。

### 1 小时 CoNote 创作会话成本对比（估算示例）

假设一次 1 小时编曲+教学会话包含 40 轮对话、20 次小节试听（每次 16s）、1 次 3 分钟参考曲局部扒谱（按 40s 片段×2）：

| 方案 | 音频总入模量 | 上下文与缓存表现 | 相对成本 |
|---|---|---|---|
| **朴素方案**（每轮塞完整 3 分钟混音 + 全工程 RPP，不脱水、不分层） | >60 分钟等效音频 | 频繁超窗重算，几乎无 KV-cache 复用 | 基准 100%（高昂且频繁触及 64 MiB/限流） |
| **CoNote 策略**（三层分层 + `<=30s` 切片 + 边界脱水 + Sidecar + Track A/B） | 主循环 ~5.3 分钟 + Sidecar ~1.3 分钟（~8,000 计费音频 tokens） | Layer 0/1 吃掉 ~40% 非听觉操作；主循环高缓存命中 | **可压缩至朴素方案的 5%–10% 以下**；在 Track A 下可轻松落入日常 Codex 订阅额度内 |

---

## 5. 未来多模型可移植性

CoNote 的核心护城河是 **AMR 符号层 + REAPER 实时桥接 + 提案 Take 教学范式 + 乐器演奏法清单**，这些资产 100% 与模型厂商解耦。LLM 侧通过 `@iki/llm-pi-ai-audio` 的 `AudioDialect` 抽象保持可替换性：

| 阶段 / 角色 | 候选模型族 | 接入方式 | 适用定位 |
|---|---|---|---|
| **当前主力锚点** | OpenAI `gpt-6.3-astra` | `openai-codex-responses`（OAuth）与 `openai-responses`（API Key） | 节奏精度、演奏法推理、作曲与教学主循环 |
| **云端多模态备选** | Google Gemini 原生音频系列 | PiAI `google-generative-ai` / `google-vertex` + 插件 `gemini-inline` 方言 | 超长整曲（>5 分钟）一次性粗听、结构段落切分、低成本 Sidecar 预筛 |
| **未来开源/本地音频模型** | 下一代开源原生音频大模型（如 Qwen-Audio 后续版本等） | 本地 vLLM / MLX / OpenAI-compatible 网关 | 离线隐私创作（未发布母带不出本机）、零边际费用草稿初检 |
| **纯文本 Layer 1 备选** | `gpt-6-luna`、DeepSeek、Claude Haiku 等 | iKi 现有 PiAI 多 provider 路由 | 路由、摘要、纯符号 AMR 批改，随时按性价比切换 |

---

## 6. 社区贡献者实网验证与凭据卫生规范

### 当前实网验证状态与社区协作

- **坦诚现状**：项目核心作者当前个人未持有 GPT / Codex 付费订阅，因此 P0/P0.5 中涉及 `gpt-6.3-astra` 的实网音频探针需要依赖持有 **ChatGPT/Codex 订阅（Track A）** 或 **OpenAI API Key（Track B）** 的外部贡献者协助跑通并回报真实数据。
- **零伪造原则**：所有探针脚本（`spikes/p0/listen.ts`、`spikes/p0/listen_codex.ts`）在缺少有效凭据时，**必须以退出码 `2` 干净退出**并打印清晰的登录/配置指引，**绝不模拟或伪造模型听觉输出**。离线环境下请使用 `--dry-run` 校验请求体、压缩率与音频体检链路。

### 凭据卫生红线（Contributor Credential Hygiene）

1. **绝不入库**：禁止将 `CONOTE_API_KEY`、`OPENAI_API_KEY`、`CONOTE_CODEX_TOKEN`、`CODEX_ACCESS_TOKEN`、`~/.iki/agent/auth.json` 或任何 JWT / `chatgpt-account-id` 写入仓库文件、测试 fixture 或 git 历史。
2. **日志自动脱敏**：`spikes/p0/listen_codex.ts` 在 `--dry-run` 与错误输出中必须对 `Authorization`、`chatgpt-account-id` 脱敏，并截断大段 `base64` 仅展示字节长度与编码前缀；贡献者在贴 Issue/PR 报告前仍须二次核查，确保未泄露个人 token 或账号 ID。
3. **禁止共享/硬编码订阅凭据**：不要在 CI Secrets 或公共脚本中共享个人 ChatGPT OAuth refresh token（refresh token 每次轮换会令其他会话失效并违反账号安全原则）。

### 实网验证回报模板（欢迎附在 Issue / PR 中）

```markdown
- 轨道：Track A (Codex OAuth) / Track B (OpenAI API Key)
- 命令：`npm run p0:listen:codex -- --model gpt-6.3-astra --transport sse`
- 音频输入：默认 8s REAPER 草稿 / 自定义音频（格式、时长、大小）
- 结果：HTTP 状态码、TTFT、总耗时、脱敏后的 `usage` JSON
- 听感评估：是否准确识别和声/乐器/节奏，有无明显幻觉或报错信息
```
