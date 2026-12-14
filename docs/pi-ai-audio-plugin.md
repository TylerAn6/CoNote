# `@iki/llm-pi-ai-audio`：PiAI 零侵入音频插件工程规格

> **核心结论**：不 fork、不 patch `@earendil-works/pi-ai`，也不阻塞于上游 PR 合并周期。利用 PiAI 原生暴露的异步 `options?.onPayload?.(payload, model)` 拦截点，在 iKi 内部 monorepo 新增独立插件包 `packages/llm-pi-ai-audio`（`@iki/llm-pi-ai-audio`），以**占位标记投影 + `onPayload` 原地改写**的方式，同时打通 **Codex OAuth 订阅轨（`openai-codex-responses`）** 与 **OpenAI API Key 轨（`openai-responses`）** 的 `GPT-6.3 Astra` 原生音频输入。

---

## 1. 设计背景与已核实前提

在 `docs/pi-ai-audio-pr.md` 中已经分析过给上游 `@earendil-works/pi-ai` 提 PR 的约束：上游 `CONTRIBUTING.md` 强调 core 极简、必须先开 issue 拿维护者 `lgtm` 才能开 PR，且给 core 的 content union 增加 `AudioContent` 会迫使全部内置 provider 表态，周期不可控。

直接审计 iKi 锁定的 `@earendil-works/pi-ai@1.9.1` 与 iKi 源码，确认了以下关键事实：

1. **PiAI 两条 OpenAI Responses 传输均原生支持异步 `onPayload`**：
   - `openai-responses.js`（第 141 行）：`const nextParams = await options?.onPayload?.(params, model);`
   - `openai-codex-responses.js`（第 183 行）：`const nextBody = await options?.onPayload?.(body, model);`
   - 调用时机位于完整请求体 `params` / `body` 组装完毕之后、JSON 序列化 / zstd 压缩 / 网络发送之前。
2. **PiAI 内置模型目录滞后于 `gpt-6.3-astra`**：
   - `@earendil-works/pi-ai@1.9.1` 的 `dist/providers/data/openai-codex.json` 仅收录 10 个模型，最高到 `gpt-6.2-astra` / `gpt-6.2-sol`，且所有条目的 `input` 均为 `["text", "image"]`。
   - 即使在 `1.10.0` 中，`ModelInputModalitySchema` 仍只有 `"text" | "image"`。因此插件必须在本地提供 **Model Capability Override**，声明 `gpt-6.3-astra` 在 `openai-codex` 与 `openai` 下的音频能力与上下文参数。
3. **iKi 已有完备的 Codex OAuth 基础设施**：
   - `iki/packages/llm-pi-ai/src/login.ts` 提供 `loginProvider('openai-codex', { authType: 'oauth' })`（走 PKCE + 自动补齐 provider 声明）；
   - `iki/packages/llm-pi-ai/src/oauth_auth.ts` 提供 `resolveOAuthApiKey('openai-codex')`，配合 `credential_store.ts` 在 `~/.iki/agent/auth.json` 上持有跨进程排他锁完成 OAuth refresh token 轮换；
   - `iki/packages/harness/src/agent/turn/tool_model_call.ts` 已在每次请求前通过 `resolveOAuthApiKeyForCall` 自动刷新 token，缺失时抛出不重试的 `ProviderLoginRequiredError`。
4. **Codex 后端的传输与文件约束**：
   - 端点为 `https://chatgpt.com/backend-api`（实际请求路径 `https://chatgpt.com/backend-api/codex/responses`），**没有 `/v1/files` 上传 API**，音频必须以 `audio_url: "data:<mime>;base64,..."` 内联发送；
   - `openai-codex-responses.js` 默认 `transport: "auto"` 优先走 WebSocket，但 WebSocket 发送**未压缩** JSON 帧且受单帧上限约束（第 30 行 `WEBSOCKET_MESSAGE_TOO_BIG_CLOSE_CODE = 1009`）；而 SSE 路径（第 131–146、261–265 行）原生调用 `node:zlib.zstdCompressSync`（level 3）并附带 `content-encoding: zstd`。因此含音频请求必须自动切 `transport: "sse"`。

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph Caller["iKi Harness / CoNote 工具调用方"]
    HIST["ChatInputMessage 历史<br/>(user audio/* file part / tool 音频输出)"]
    CFG["ProviderConfig + ModelId<br/>(openai-codex 或 openai)"]
  end

  subgraph Plugin["@iki/llm-pi-ai-audio (iKi monorepo 内部插件包)"]
    OVR["ModelCapabilityOverride<br/>补齐 gpt-6.3-astra 音频能力"]
    GUARD["AudioSafetyGuard<br/>白名单校验 / RMS 静音体检 / <=30s 切片 / 64 MiB 上限"]
    DEHY["AudioDehydrator<br/>compaction / window 边界脱水旧轮次音频"]
    PROJ["MarkerProjector<br/>audio part -> TextContent 占位标记<br/>+ 请求作用域 AudioAttachmentMap"]
    REWRITE["Async onPayload Rewriter<br/>标记 -> input_audio (inline / file_id)"]
    CACHE["FileIdCache (SHA-256)<br/>仅 Track B openai-responses 使用"]
    XPORT["TransportSelector<br/>Codex 含音频自动强制 transport: 'sse'"]
  end

  subgraph PiAI["@earendil-works/pi-ai (零修改 / Zero Fork)"]
    PI_OAI["openai-responses.js<br/>L141 await options.onPayload(params, model)"]
    PI_CDX["openai-codex-responses.js<br/>L183 await options.onPayload(body, model)<br/>L261 zstdCompressSync -> SSE"]
  end

  subgraph Upstream["上游服务端"]
    EP_OAI["Track B: https://api.openai.com/v1<br/>/files + /responses"]
    EP_CDX["Track A: https://chatgpt.com/backend-api<br/>/codex/responses (SSE + zstd)"]
  end

  HIST --> GUARD --> DEHY --> PROJ
  CFG --> OVR
  PROJ -->|"合法 PiMessage (仅 text/image)"| PI_OAI
  PROJ -->|"合法 PiMessage (仅 text/image)"| PI_CDX
  PROJ --> XPORT
  XPORT -->|"transport: 'sse'"| PI_CDX
  PI_OAI <-->|"onPayload"| REWRITE
  PI_CDX <-->|"onPayload"| REWRITE
  REWRITE <--> CACHE
  PI_OAI --> EP_OAI
  PI_CDX --> EP_CDX
```

### 双通道听觉定位（主循环直听 vs Sidecar 子代理）

`@iki/llm-pi-ai-audio` 不取代 Sidecar 工具，而是补齐 CoNote 架构中的**双通道听觉体系**：

| 通道 | 实现路径 | 适用场景 | 音频规模 | 优势 |
|---|---|---|---|---|
| **主循环直听** | 主对话通过 `@iki/llm-pi-ai-audio` 直传 `input_audio` | 精细编曲协同、提案 Take A/B 对比、示范教学点评、音色/律动即时诊断 | 单次 `<= 30s`（4–16 小节） | 零转述信息损失，模型同时看见 AMR 符号与声音细节 |
| **Sidecar 子代理** | `daw_listen` / `transcribe` 在独立上下文内调用模型 | 整首曲目 Demucs/RoFormer 分轨后多轨逐段扒谱、批量扫描 | 整曲多轨（数分钟分片） | 严格隔离音频 token 体积，只把结构化 AMR 与摘要回传主循环 |

---

## 3. 核心 TypeScript 接口定义

插件包 `packages/llm-pi-ai-audio/src/types.ts` 导出以下稳定契约：

```ts
/**
 * OpenAI Responses API 音频格式白名单。
 * 严禁 FLAC（audio/flac）：官方文档与探针确认不被接受。
 */
export type AudioMimeType =
  | 'audio/wav'
  | 'audio/mpeg'
  | 'audio/mp4'
  | 'audio/webm'
  | 'audio/ogg'
  | 'audio/pcm';

export const ALLOWED_AUDIO_MIME_TYPES: ReadonlySet<AudioMimeType> = new Set([
  'audio/wav',
  'audio/mpeg',
  'audio/mp4',
  'audio/webm',
  'audio/ogg',
  'audio/pcm',
]);

/** 目标线协议方言（预留未来多模型扩展点） */
export type AudioDialect =
  | 'openai-responses'
  | 'openai-codex-responses'
  | 'gemini-inline';

/** PCM 裸流附加格式说明（仅 audio/pcm 必填） */
export interface PcmAudioFormat {
  type: 'audio/pcm';
  sample_rate: 16000 | 24000 | 44100 | 48000;
}

/** 音频体检指标（由 ffmpeg volumedetect 生成） */
export interface AudioHealthStats {
  durationSec: number;
  meanVolumeDb: number;
  maxVolumeDb: number;
  decodedBytes: number;
  isSilent: boolean;
}

/** 音频数据来源 */
export type AudioSource =
  | { kind: 'path'; filePath: string }
  | { kind: 'bytes'; data: Uint8Array; filename?: string }
  | { kind: 'file_id'; fileId: string };

/** 单条经安全体检后的音频附件 */
export interface AudioAttachment {
  /** 请求内唯一 ID，用于生成不可碰撞占位标记 */
  id: string;
  source: AudioSource;
  mimeType: AudioMimeType;
  /** 编码后字节的 SHA-256（用于 Track B Files API 缓存去重） */
  sha256: string;
  health: AudioHealthStats;
  /** 可选：原始音频切片范围与语义标签（脱水时写入文本桩） */
  label?: string;
  sliceRange?: { startSec: number; durationSec: number; barRange?: string };
  pcmFormat?: PcmAudioFormat;
  /** 可选：脱水后保留的简短听感/元数据摘要 */
  dehydratedSummary?: string;
}

/** 历史音频保留与安全上限策略 */
export interface AudioRetentionPolicy {
  /**
   * 活跃上下文中最多保留多少轮含原始音频的消息。
   * 默认 2（当前轮 + 上 1 轮），更早轮次在脱水边界转为文本桩。
   */
  keepRecentAudioTurns: number;
  /**
   * 何时执行历史脱水，严禁每轮原地改写已入 KV-cache 前缀的旧消息。
   * - 'compaction': 仅在 iKi 触发会话压缩时脱水
   * - 'window': 仅在显式滑动窗口重置点脱水
   */
  dehydrateBoundary: 'compaction' | 'window';
  /** 推荐交互切片上限（秒），默认 30 */
  recommendedMaxSliceSec: number;
  /** 单段硬上限（秒），默认 1200（20 分钟） */
  hardMaxClipSec: number;
  /** 单次请求全部音频解码后体积硬上限（字节），默认 64 MiB */
  maxDecodedBytesPerRequest: number;
  /** 内联 base64 单文件体积上限（字节），默认 50 MiB */
  maxInlineBytes: number;
  /** 静音判定阈值（dB），默认 -75（maxVolumeDb <= -75 视为静音报错） */
  silenceThresholdDb: number;
}

export const DEFAULT_AUDIO_RETENTION_POLICY: AudioRetentionPolicy = {
  keepRecentAudioTurns: 2,
  dehydrateBoundary: 'compaction',
  recommendedMaxSliceSec: 30,
  hardMaxClipSec: 1200,
  maxDecodedBytesPerRequest: 64 * 1024 * 1024,
  maxInlineBytes: 50 * 1024 * 1024,
  silenceThresholdDb: -75,
};

/** Track B Files API SHA-256 缓存接口 */
export interface AudioFileIdCache {
  get(sha256: string): Promise<{ fileId: string; expiresAt?: number } | null>;
  set(sha256: string, entry: { fileId: string; expiresAt?: number }): Promise<void>;
  delete(sha256: string): Promise<void>;
}

/** 本地 Model Capability Override（弥补 PiAI catalog 未及时更新） */
export interface AudioModelCapabilityOverride {
  providerType: 'openai-codex' | 'openai';
  modelId: string;
  api: 'openai-codex-responses' | 'openai-responses';
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  input: readonly ('text' | 'image' | 'audio')[];
  /** 上下文约 600 tokens/min；计费约 1200 input tokens/min */
  audioContextTokensPerMin: number;
  audioBilledInputTokensPerMin: number;
}

/** 插件初始化与单次调用配置 */
export interface AudioPluginOptions {
  /** 强制指定方言；缺省根据 model.api 自动推导 */
  dialect?: AudioDialect;
  retention?: Partial<AudioRetentionPolicy>;
  /**
   * Track B (openai-responses) 内联阈值（秒）。
   * <= inlineThresholdSec 且未复用时走 inline audio_url；更长或复用时走 Files API。
   * Track A (openai-codex-responses) 忽略此项，始终走 inline audio_url。
   * 默认 30。
   */
  inlineThresholdSec?: number;
  /** Track B 文件上传缓存 */
  fileIdCache?: AudioFileIdCache;
  /** 含音频且 api === 'openai-codex-responses' 时是否强制 transport: 'sse'，默认 true */
  forceCodexSseOnAudio?: boolean;
  /**
   * 工具返回携带音频时的放置策略：
   * - 'inline_output': 写入 function_call_output.output 内容数组
   * - 'synthetic_user_message': 紧随 function_call_output 插入合成 role:'user' 音频消息（兼容性兜底）
   */
  toolAudioPlacement?: 'inline_output' | 'synthetic_user_message';
  /** 允许绕过静音检查（仅用于特殊调试，默认 false） */
  allowSilentOverride?: boolean;
  /** 附加本地模型能力覆盖表 */
  modelOverrides?: readonly AudioModelCapabilityOverride[];
}
```

### 默认本地 Model Capability Override 表

针对 `@earendil-works/pi-ai@1.9.1` 尚未收录 `gpt-6.3-astra`（且 `openai-codex.json` 最高仅至 `gpt-6.2-astra`）的现状，插件内置默认覆写表：

```ts
export const BUILTIN_AUDIO_MODEL_OVERRIDES: readonly AudioModelCapabilityOverride[] = [
  {
    providerType: 'openai-codex',
    modelId: 'gpt-6.3-astra',
    api: 'openai-codex-responses',
    baseUrl: 'https://chatgpt.com/backend-api',
    contextWindow: 272_000,
    maxTokens: 128_000,
    input: ['text', 'image', 'audio'],
    audioContextTokensPerMin: 600,
    audioBilledInputTokensPerMin: 1_200,
  },
  {
    providerType: 'openai',
    modelId: 'gpt-6.3-astra',
    api: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    contextWindow: 272_000,
    maxTokens: 128_000,
    input: ['text', 'image', 'audio'],
    audioContextTokensPerMin: 600,
    audioBilledInputTokensPerMin: 1_200,
  },
];
```

---

## 4. Marker 投影与 `onPayload` 改写生命周期

整个插件执行遵循 **5 阶段无副作用流水线**，无音频消息时完全零开销（Zero-Overhead Passthrough）。

```mermaid
sequenceDiagram
  participant H as iKi Harness (tool_model_call)
  participant P as @iki/llm-pi-ai-audio
  participant A as pi_adapter (callPiChat)
  participant PI as @earendil-works/pi-ai
  participant UP as OpenAI / Codex Endpoint

  H->>P: 1. prepareAudioProjection(history, model, options)
  P->>P: 格式白名单检查 (拒 FLAC) + RMS 静音体检 + 64 MiB 校验
  P->>P: 在 compaction/window 边界脱水超窗历史音频
  P-->>H: 返回 { piMessages(含占位标记), hasAudio, attachmentMap, transportOverride }
  H->>A: 2. callPiChat(model, context, { onPayload, transport })
  A->>PI: 3. stream(model, piContext, streamOptions)
  PI->>PI: buildParams() / buildRequestBody() 生成完整 payload
  PI->>P: 4. await options.onPayload(payload, model)
  alt Track A: openai-codex-responses
    P->>P: 替换标记为 { type: "input_audio", audio_url: "data:audio/mpeg;base64,..." }
  else Track B: openai-responses
    P->>P: <=30s 内联 audio_url; >30s 或复用查 SHA-256 缓存 -> POST /v1/files -> file_id
  end
  P-->>PI: 返回改写后的 payload
  alt Track A (hasAudio === true)
    PI->>PI: transport === "sse" -> zstdCompressSync (level 3)
    PI->>UP: POST /codex/responses (Content-Encoding: zstd, Accept: text/event-stream)
  else Track B
    PI->>UP: POST /v1/responses (JSON)
  end
  UP-->>PI: SSE 事件流
  PI-->>H: AssistantMessageEventStream
```

### 阶段 1：音频安全准入（`AudioSafetyGuard`）

在任何音频进入投影之前执行同步/异步前置校验：

1. **格式白名单**：仅放行 `wav / mp3 / m4a / webm / ogg / pcm`；遇到 `audio/flac` 或 `.flac` 立即抛出 `AudioUnsupportedFormatError`（明确提示 Responses API 不支持 FLAC，建议转码为单声道 24kHz MP3 96k 或 WAV）。
2. **强制静音体检**：执行与 `CoNote/packages/bridge/src/audio.ts` 中 `measureAudio()` 一致的 `ffmpeg -af volumedetect` 检查；当 `maxVolumeDb <= -75 dB`（且未开启 `allowSilentOverride`）时直接抛出 `AudioSilentInputError`——避免 REAPER 缺插件导致“退出码 0 但输出静音”的音频浪费模型额度。
3. **切片与体积硬门禁**：
   - 超过 `recommendedMaxSliceSec`（30s）记录告警并建议按小节范围切片；
   - 单段超过 `hardMaxClipSec`（20 分钟）硬拒绝；
   - 累加当前请求全部活跃音频的 `decodedBytes`（估算或实测 PCM 解码尺寸），超过 `64 MiB` 硬拒绝；
   - 走内联路径时单文件超过 `50 MiB` 硬拒绝。

### 阶段 2：历史音频脱水与 KV-Cache 保护（`AudioDehydrator`）

- **保留窗口**：保留**当前轮 + 上 1 轮**含音频消息的原始音频（`keepRecentAudioTurns = 2`），足以覆盖“听旧版 → 修改 → 听新版 A/B 对比”的最核心音乐闭环。
- **脱水时机（核心 KV-Cache 纪律）**：
  - 绝不在每轮请求动态把历史里的音频改成文本——那样会导致每轮的 prompt prefix 发生变化，彻底击穿 OpenAI / Codex 的 prompt cache（`prompt_cache_key`）。
  - 脱水**仅发生在 compaction 边界或显式 window 切换点**：历史消息一旦在边界被脱水为确定性文本桩，随后多轮均保持逐字节不变：
    ```text
    [audio_dehydrated id=aud_7f3a label="Bars 9-16 Bass Proposal" duration=16.0s mime=audio/mpeg max_db=-6.4 summary="C-Am-F-G 120bpm 贝斯提案渲染，第12小节出现低频浑浊"]
    ```
  - 当会话切换到不支持音频的模型（例如 Layer 1 文本模型）时，为避免上游 400 错误，插件在投影阶段将全部未脱水音频统一降级为上述文本桩。

### 阶段 3：占位标记投影（`MarkerProjector`）

- 占位标记格式：
  ```text
  [[__IKI_AUDIO_REF__:v1:<random-hex-id>]]
  ```
- 每次请求生成一个私有的 `Map<string, AudioAttachment>`，标记中的随机 ID 仅在本次请求有效，天然防跨请求注入和正文文本碰撞（模型历史文本中即便出现类似字符串，只要不在本次 `attachmentMap` 中就不会被误替换）。
- 对 `user` 消息里的 `file` part（`mediaType.startsWith('audio/')`），投影为合法的 PiAI `TextContent`：`{ type: 'text', text: '[[__IKI_AUDIO_REF__:v1:<id>]]' }`。
- 对工具结果（`daw_listen` / `daw_render` 的主循环直听模式），在工具输出文本末尾附带同一标记并注册附件。
- 若本次请求 `attachmentMap.size === 0`（纯文本/图片轮次），**不注入 `onPayload`，不覆盖 `transport`**，对非音频请求零性能、零行为影响。

### 阶段 4：`onPayload(payload, model)` 异步原地改写

在 PiAI 组装完完整 `params` / `body` 后执行：

1. 递归扫描 `payload.input` 数组：
   - 匹配 `role === 'user'` 且 `Array.isArray(item.content)` 中的 `type === 'input_text'` 元素；
   - 匹配 `type === 'function_call_output'` 中的 `output` 字段（按 `toolAudioPlacement` 策略决定原地展开为数组，或在紧随其后追加合成 `role: 'user'` 消息）。
2. 将命中的 marker 替换为**严格符合 Responses API 规范的兄弟字段结构**（绝非 Chat Completions 的嵌套 `input_audio: { data, format }` 写法）：
   - **内联 MP3 / WAV（Track A 必选，Track B 短切片默认）**：
     ```json
     {
       "type": "input_audio",
       "audio_url": "data:audio/mpeg;base64,<base64>"
     }
     ```
   - **Files API 引用（仅 Track B `> 30s` 或跨轮复用）**：
     ```json
     {
       "type": "input_audio",
       "file_id": "file-abc123"
     }
     ```
   - **PCM 裸流**：
     ```json
     {
       "type": "input_audio",
       "audio_url": "data:audio/pcm;base64,<base64>",
       "format": { "type": "audio/pcm", "sample_rate": 16000 }
     }
     ```
3. **Track B SHA-256 上传缓存**：上传前按 `attachment.sha256` 查 `fileIdCache`，命中则直接复用 `file_id`；未命中则异步 `POST ${baseUrl}/files`（`FormData`: `purpose=user_data`, `file=Blob`），写入缓存并返回 `file_id`。

### 阶段 5：Codex 传输层自动切 SSE

当 `hasAudio === true` 且 `model.api === 'openai-codex-responses'` 且 `forceCodexSseOnAudio !== false` 时，插件向 `callPiChat` 传入 `transport: 'sse'`：
- 绕过 WebSocket 未压缩单帧上限（`code 1009`）与一次必然失败的握手回退；
- 直接走 `openai-codex-responses.js` 第 261–265 行的 `zstdCompressSync`（level 3）请求体压缩通道（base64 音频经 zstd 仍有可观压缩与 JSON 结构压缩收益，且流式 HTTP POST 无 WS 帧长限制）。

---

## 5. 双轨对比：`openai-responses` vs `openai-codex-responses`

| 维度 | Track A：`openai-codex-responses` | Track B：`openai-responses` |
|---|---|---|
| **目标用户与额度** | ChatGPT / Codex 订阅用户（直接消耗订阅额度） | OpenAI Platform API Key 用户（按量计费） |
| **认证与刷新方式** | `loginProvider('openai-codex', { authType: 'oauth' })` + `resolveOAuthApiKey('openai-codex')`（`~/.iki/agent/auth.json` 带排他锁轮换） | 静态 `sk-...` API Key（环境变量或 iKi store） |
| **Endpoint** | `https://chatgpt.com/backend-api/codex/responses` | `https://api.openai.com/v1/responses` |
| **必需请求头** | `Authorization: Bearer <oauth_jwt>`、`chatgpt-account-id`（自 JWT claim `https://api.openai.com/auth` 提取）、`OpenAI-Beta: responses=experimental`、`originator`、`accept: text/event-stream` | `Authorization: Bearer sk-...`、`Content-Type: application/json` |
| **Files API (`/v1/files`)** | **不支持**（`chatgpt.com/backend-api` 无 `/v1/files`） | **支持**（`purpose=user_data`，配合 SHA-256 缓存） |
| **音频载荷方式** | 强制内联 `audio_url: "data:<mime>;base64,..."` | 短切片（`<= 30s`）默认内联 `audio_url`；长片段或复用走 `file_id` |
| **传输协议与压缩** | 默认 `auto`（优先 WS，大帧触发 `code 1009`）；**含音频由插件自动强制 `transport: "sse"`，启用 `content-encoding: zstd`** | 标准 HTTP POST + SSE（OpenAI SDK `client.responses.create`） |
| **`store` 字段要求** | 必须为 `store: false`（服务端明确拒绝 `store: true`） | 可选，默认受 SDK / 服务端策略控制 |
| **`onPayload` 钩子位置** | `openai-codex-responses.js` 第 183 行（异步） | `openai-responses.js` 第 141 行（异步） |
| **PiAI 1.9.1 Catalog 现状** | `openai-codex.json` 仅至 `gpt-6.2-astra` → **需要本地 Model Capability Override** | `openai.json` 无 `gpt-6.3-astra` 且 `1.10.0` 无 `"audio"` → **需要本地 Model Capability Override** |
| **音频计费感知** | 计入订阅周期用量窗口（触顶返回 `usage_limit_reached` + `resets_at`） | 上下文 ~600 tokens/min，计费 1,200 input tokens/min |

---

## 6. iKi Monorepo 精确集成接缝

所有改动严格限定在 iKi 自身包内，**零修改 `node_modules/@earendil-works/pi-ai`**：

| 目标文件 | 精确位置 | 最小改动说明 |
|---|---|---|
| `iki/packages/llm-pi-ai-audio/` *(新增包)* | 新建独立 workspace 包 `@iki/llm-pi-ai-audio` | 实现 `AudioSafetyGuard`、`AudioDehydrator`、`MarkerProjector`、`createAudioPayloadRewriter`、`FileIdCache`、`BUILTIN_AUDIO_MODEL_OVERRIDES` |
| `iki/packages/llm-pi-ai/src/pi_adapter.ts` | `projectHistoryToPiContext`（L241–407） | 增加可选 `audioProjector` 参数：当 `user` 消息含 `type === 'file'` 且 `mediaType.startsWith('audio/')` 时交由插件投影为占位标记，不再抛 `PiProjectionError`；`tool` 消息同理支持音频附件投影 |
| `iki/packages/llm-pi-ai/src/pi_adapter.ts` | `callPiChat`（L414–467） | 在 `options` 签名与 `streamOptions` 中透传可选 `onPayload` 与 `transport` 字段（对 `openai-responses` 和 `openai-codex-responses` 生效） |
| `iki/packages/llm-pi-ai/src/factory.ts` | `resolvePiModelCapability`（L67–120） | 在合并 `models.dev` 与 `lookupPiBuiltinModel` 后，叠加 `@iki/llm-pi-ai-audio` 的 `BUILTIN_AUDIO_MODEL_OVERRIDES`，使 `gpt-6.3-astra` 在两轨下具备正确窗口与音频能力声明 |
| `iki/packages/llm-pi-ai/src/factory.ts` | `resolvePiTurnSupply`（L443–476） | 准入检查调用 `projectHistoryToPiContext` 时传入音频投影器，避免含音频历史被误判为 `cause: 'domain'` |
| `iki/packages/llm-pi-ai/src/factory.ts` | `generateViaPi`（L478–608） | 对齐 `tool_model_call.ts`：当 `config.authType === 'oauth'` 时先调用 `resolveOAuthApiKey`；接入音频插件的 `onPayload` 与 `transport` |
| `iki/packages/harness/src/agent/turn/tool_model_call.ts` | `defaultPiToolModelCall`（L201–254） | 复用既有 `resolveOAuthApiKeyForCall`；在构建请求前调用插件准备 `onPayload` 与 `transportOverride`（Codex 含音频时为 `'sse'`）并传给 `callPiChat` |
| `iki/packages/llm-pi-ai/src/login.ts` & `oauth_auth.ts` | 无需改动 | 直接复用 `loginProvider('openai-codex', { authType: 'oauth' })`、`resolveOAuthApiKey('openai-codex')` 与 `credential_store.ts` 文件锁 |

---

## 7. 故障、降级与回退矩阵

| 故障场景 | 检测方式 | 系统行为（禁止静默吞错） |
|---|---|---|
| **输入格式为 FLAC 或非白名单 MIME** | `ALLOWED_AUDIO_MIME_TYPES` 校验 | 本地立即抛出 `AudioUnsupportedFormatError`，提示 Responses API 不支持 FLAC，要求先转单声道 MP3 96k 或 WAV |
| **渲染输出静音**（如 REAPER 缺 JSFX/VST） | `measureAudio()` 检测 `maxVolumeDb <= -75 dB` | 硬拒绝抛出 `AudioSilentInputError`，绝不向模型发送静音浪费额度 |
| **音频超过 64 MiB 解码上限或单段 > 20 分钟** | 累加请求内音频 `decodedBytes` / `durationSec` | 硬拒绝抛出 `AudioBudgetExceededError`，提示按 `<= 30s` 小节切片 |
| **Codex OAuth 未登录或刷新令牌失效** | `resolveOAuthApiKey('openai-codex')` 返回 `null` | 抛出 `ProviderLoginRequiredError('openai-codex')`（不重试），提示运行 `iki login openai-codex` |
| **Codex 端点 HTTP 400 拒绝 `input_audio` 或未知模型 ID** | 上游返回 400 错误体 | 向上透出明确诊断（区分协议拒绝 vs 模型未开放），引导切换 Track B API Key 或 Sidecar `daw_listen`；**严禁静默剥离音频伪装成功** |
| **Codex 订阅额度耗尽** | 429 / `usage_limit_reached` + `resets_at` | 复用 PiAI 友好提示（含预计恢复分钟数），允许用户一键切 Track B API Key 继续 |
| **WebSocket 大帧关闭 `code 1009`** | 仅当用户手动强行覆盖 `transport: 'auto'` 时可能触发 | 捕获 `1009` 后会话级锁定回退 `transport: 'sse'` 并自动重试一次 |
| **Track B Files API 上传失败** | `POST /v1/files` 非 2xx | 若单文件 `<= 30s` 且 `<= 50 MiB`，告警并自动降级为 inline `audio_url`；否则明确报错 |
| **后端不接受 `function_call_output` 内嵌 `input_audio`** | 400 指出 `function_call_output` 不支持 `input_audio` | 切换插件选项 `toolAudioPlacement: 'synthetic_user_message'`，紧随工具输出追加合成 `role: 'user'` 音频消息 |
| **同一会话中途切到纯文本模型（如 Layer 1）** | 模型能力声明无 `'audio'` | 投影阶段自动将历史音频全部脱水为文本桩，保证对话不断裂、不触发 400 |

---

## 8. 测试与验证计划

### A. 离线单元测试与本地 Mock（CI 必跑，0 Token）

1. **格式与安全门禁测试**：
   - 白名单内 6 种 MIME 全部放行；`audio/flac` 明确拒绝。
   - 构造静音 WAV（`-inf dB`）与正常正弦波 WAV，验证静音被硬拒绝、正常音频通过。
   - 构造超 64 MiB 累计解码尺寸与超 1200s 时长元数据，验证硬拒绝。
2. **Marker 投影与 `onPayload` 改写测试**：
   - 验证纯文本/图片历史不注册 `onPayload`、不改 `transport`（零开销）。
   - 验证 `user` 消息图文音混排被精确改写为 `[input_text, input_audio, input_text]`，且 `audio_url` / `file_id` 为 `type` 的兄弟字段。
   - 验证 `function_call_output` 的两种 `toolAudioPlacement` 策略输出正确 JSON 形状。
   - 验证正文中人为写入伪造的 `[[__IKI_AUDIO_REF__:v1:fake]]` 不会被误替换。
3. **历史脱水与 KV-Cache 稳定性测试**：
   - 模拟 4 轮含音频对话：在未到 compaction 边界时，前缀字节序列化 100% 稳定；触发 compaction 后，仅保留最近 2 轮（当前 + 上 1 轮）原始音频，前 2 轮转为确定性文本桩。
4. **Codex 传输与 zstd Mock Server 测试**：
   - 本地起 Node HTTP server 模拟 `/codex/responses` SSE 响应，验证含音频时 `transport` 自动为 `'sse'`、请求头包含 `content-encoding: zstd` 与 `chatgpt-account-id`，且服务端 `zstdDecompressSync` 解包后包含合法 `input_audio`。
5. **Track B Files API SHA-256 缓存测试**：
   - 同一段 `> 30s` 音频发两轮请求，验证 `POST /v1/files` 仅调用一次，第二轮命中缓存直接填 `file_id`；模拟 `/v1/files` 返回 503 时，短音频降级为 inline，长音频显式报错。

### B. 社区实网探针（Live Probes，需真实凭据）

由于核心作者当前未持有 GPT/Codex 个人订阅，实网验证拆分为零伪造的两条探针命令，供持有对应凭据的贡献者执行：

```bash
# 1. Track A (Codex OAuth) 离线 Dry-Run（无需凭据，CI/本地随时可跑）
npm run p0:listen:codex -- --dry-run

# 2. Track A (Codex OAuth) 实网探针（读取 ~/.iki/agent/auth.json 或 CONOTE_CODEX_TOKEN）
npm run p0:listen:codex -- --model gpt-6.3-astra --transport sse

# 3. Track B (OpenAI API Key) 实网探针（对比 file_id 与 inline base64）
CONOTE_API_KEY=sk-... npm run p0:listen
CONOTE_API_KEY=sk-... npm run p0:listen -- --inline
```

实网探针核验收据：
- 确认 `https://chatgpt.com/backend-api/codex/responses` 接受 `model: "gpt-6.3-astra"` + `input_audio`（`audio_url` 内联）+ `content-encoding: zstd` SSE；
- 记录 TTFT、总往返耗时、服务端返回的实际 `usage`（对照 600 上下文 / 1,200 计费 tokens/min 基准）；
- 检查模型对 C–Am–F–G 三轨草稿（Pad / Bass / Lead）的配器、和声与问题诊断准确度。
