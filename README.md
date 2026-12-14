# CoNote

English | [简体中文](README.zh-CN.md)

An Agent-native, Human-in-the-loop **ADE inside your DAW** (REAPER v1), powered by the [iKi](https://github.com/irorange27/iKi) agent harness and native audio LLMs (GPT-6.3 Astra).

> **Not Suno. Not another thin DAW MCP.**
> REAPER edits and renders, iKi runs the agent loop, and CoNote is the **score-level semantic & control-signal layer** in between — plus a zero-jargon, native conversation and review inspector right inside REAPER.

---

## Why CoNote?

GPT-6.3 Astra's breakthrough in native audio understanding and transcription marks the **IDE → ADE inflection point for DAWs**. Yet today's AI music tools fall into two unsatisfying extremes:

1. **Black-box generators (like Suno)** spit out finished audio in one shot — stripping away creative ownership, fine-grained editing, and the joy of actually making music.
2. **Thin DAW MCP wrappers** poke at one parameter per tool call with no persistent musical state, no ears, and raw JSON dumps.

**CoNote takes the third path: a Human-in-the-loop DAW Co-Author & Teacher.**

- **Full creative ownership**: Select 4 bars, a single track, or a few notes in the MIDI Editor. Proposals land as non-destructive **Proposal Takes** (same-track A/B) or side-by-side **Companion Teacher Tracks**, wrapped in a **single Undo block** (`Cmd+Z` reverts an entire step).
- **Born from the real pain of self-learning DTM**: Watching tutorials without project files and trying to bridge the chasm between music theory and a DAW piano roll is brutal. Every CoNote edit can carry note-level `why` explanations and step-by-step playback demonstrations.
- **Beginner-to-Expert mission**: Even a complete beginner who knows nothing about AI or DAWs should be able to open REAPER, launch a sounding starter project in one click, collaborate in plain musical language, and gradually grow into a DTM expert.

---

## Architecture at a Glance

- **General Control Signal Engine + Pluggable Domain Packs**
  CoNote operates on universal DAW control signals — **Notes, CC/Automation, Track/FX/Routing Topology, and Audio Feedback** — so it works with **any virtual instrument** you already own. Genre/instrument intelligence lives in pluggable **Domain Packs** rather than hardcoded hacks.
  - **v1 Flagship Showcase — Drum Track Domain Pack**: Our empirical transcription benchmark showed GPT-6.3 Astra has extraordinary rhythmic precision, while complex high-reverb mixes can cause overtone hallucinations or merged guitar parts. Starting with Drums lets us showcase a rock-solid end-to-end groove co-writing loop while grounding FX/Notes separation, instrument profiles, deterministic 0-token transforms (`quantize`/`swing`/`humanize`), and playability linting.
- **Lossless AMR + Three Layers of Context**
  - **L1 Symbolic ([AMR](docs/architecture.md))**: Compact text notation with stable note IDs that round-trips REAPER MIDI losslessly, sent as incremental `<system_reminder>` diffs to preserve KV-cache efficiency.
  - **L2 Auditory (`listen`)**: Scoped offline render + mandatory RMS silence health check → native audio (`wav`/`mp3`/`m4a`/`webm`/`ogg`/`pcm` — **never FLAC**) fed directly to the model.
  - **L3 Live (planned)**: Real-time audio ring buffer for *"listen to what I just played."*
- **Native, Zero-Jargon REAPER Context Inspector**
  A lightweight ReaImGui panel visually synced with REAPER's native theme (`GetThemeColor`). No AI engineering jargon (`threadId`, `MCP`, `AMR`, `RPC`) leaks into the main UI — diagnostics stay tucked inside a collapsed drawer.
- **Dual-Track GPT-6.3 Astra Audio Plugin (`@iki/llm-pi-ai-audio`)**
  An internal monorepo plugin in [iKi](https://github.com/irorange27/iKi) built cleanly on `@earendil-works/pi-ai`'s native `onPayload` hook (**zero fork** of PiAI). Supports both:
  - **ChatGPT / Codex OAuth subscription quota** (`openai-codex-responses` via inline `audio_url` + SSE transport), and
  - **OpenAI API Key** (`openai-responses` via inline `audio_url` or Files API `file_id`).
- **DAW-Agnostic Core (`DawHostPort`)**
  Core musical semantics are separated from the host via `DawHostPort`. **REAPER** is our v1 Reference Host (plain-text `.rpp`, full scripting API, ~140x offline shadow render), leaving clean adapter seams for Ableton Max for Live and DAWproject in Phase 3.

---

## Measured, Not Assumed

Every risky assumption is tested against real REAPER renders and automated suites first. See [`docs/p0-findings.md`](docs/p0-findings.md) and [`docs/p1-notes.md`](docs/p1-notes.md).

| Question | Status | Verified Result |
|---|---|---|
| Do core modules & Bridge ↔ Lua E2E work? | **Verified** | **56 unit & E2E tests passing** (`npm test`: AMR, RPP, Bridge ↔ real Lua 5.4, RMS silence check, MCP stdio, REAPER render) |
| Does AMR round-trip REAPER MIDI losslessly? | **Verified** | **Yes** — 249 notes + 43 controller events, byte-for-byte identical; projects rebuilt solely from AMR render **bit-identical audio** |
| Is scripted offline rendering fast & safe enough for an agent loop? | **Verified** | **Yes** — ~1.1s fixed startup + ~14ms/bar marginal (~140x realtime); concurrent macOS shadow instances render without UI popups and produce bit-identical audio; RMS check catches missing-plugin silent renders |
| Do non-destructive Proposal Takes work as A/B version control? | **Verified** | **Yes** (`npm run p1:takes`) — REAPER plays the last take without requiring `TAKE SEL`; 64-patch bass write keeps bars 1–8 bit-identical while modifying bars 9–16 |
| Can rendered audio reach GPT-6.3 Astra via API Key & Codex OAuth? | **Help Wanted!** | **Probes ready, unmeasured** — Both `npm run p0:listen` (API Key) and `npm run p0:listen:codex` (Codex OAuth) are ready (exiting cleanly with code `2` when unauthenticated; never faked). The maintainer currently has no GPT/Codex subscription — **this is our #1 Help Wanted task!** |

---

## Co-Build CoNote (Bring Your AI Agent &/or Token Quota!)

CoNote is designed from day one to be built in the open by musicians, DAW builders, and developers collaborating with their own AI coding agents:

- **No GPT/Codex subscription? No problem!** Most of Phase 1.5 is marked `[Keyless / Local Only]` — you can build the Drum Domain Pack (`packages/music-ops`), `packages/daemon`, REAPER Bridge guardrails, or ReaImGui Inspector v2 with just Node >= 24 (and optional REAPER 7.x).
- **Have a ChatGPT/Codex subscription or OpenAI API Key?** Running the Phase 0.5 live audio probes (`npm run p0:listen:codex` / `npm run p0:listen`) and contributing real findings to [`docs/p0-findings.md`](docs/p0-findings.md) is the single highest-impact contribution right now.

Start here:
- Pick a modular, scoped workstream in **[`ROADMAP.md`](ROADMAP.md)**
- Read the Human + AI Agent co-contribution guide in **[`CONTRIBUTING.md`](CONTRIBUTING.md)**

---

## Documentation Map

| Document | What's Inside |
|---|---|
| [`ROADMAP.md`](ROADMAP.md) | Phased workstreams (Phase 0.5 → 3) with claim tags, owned paths, acceptance criteria, and verification commands |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | "Measured, not assumed" ethos, claiming workstreams, AI agent co-contribution rules, credential hygiene, and `CoNote` vs `iKi` boundaries |
| [`docs/architecture.md`](docs/architecture.md) | Full architecture (v0.2): Control Signals, Domain Packs, `DawHostPort`, 4-tier guardrails, AMR, and rendering loop |
| [`docs/interaction-modes.md`](docs/interaction-modes.md) | DAW interaction & app behavior matrix: Proposal Take vs Companion Teacher Track, 4 Inspector states, zero-jargon UX |
| [`docs/pi-ai-audio-plugin.md`](docs/pi-ai-audio-plugin.md) | Engineering spec for internal monorepo plugin `@iki/llm-pi-ai-audio` (zero PiAI fork, Codex SSE inline + API Key Files API) |
| [`docs/llm-strategy.md`](docs/llm-strategy.md) | Model & token strategy: 3-tier execution (Layer 0 local 0-token ops → fast text → Astra native audio), KV-cache & audio dehydration |
| [`docs/p0-findings.md`](docs/p0-findings.md) | Empirical P0 measurements (AMR bit-identical audio, render latency, shadow instances, silent-render trap) |
| [`docs/p1-notes.md`](docs/p1-notes.md) | P1 implementation & verification notes (`.rpp` round-trip, Proposal Take proof, real-time Lua bridge, MCP server) |

---

## Repository Layout

```text
packages/amr/      AMR ⇄ REAPER MIDI lossless codec + tests
packages/rpp/      .rpp byte-exact parser / serializer / editor
packages/bridge/   Local atomic-mailbox bridge, JSON-RPC protocol & RMS audio health check
packages/mcp/      Zero-dependency stdio MCP server (7 coarse-grained daw_* tools)
reaper/            REAPER Lua scripts (CoNote.lua, CoNote_Bridge.lua) & draft JSFX synth
spikes/            P0/P1 empirical probes (amr_roundtrip, render_speed, listen, listen_codex, takes)
src/               CLI entrypoints (src/cli.ts, src/mcp.ts)
scripts/           REAPER resource symlink installer
docs/              Architecture, interaction matrix, PiAI audio plugin spec, LLM strategy & empirical logs
```

*Planned Phase 1.5 packages (claimable in [`ROADMAP.md`](ROADMAP.md)): `packages/daemon` (`iki daw` host surface) and `packages/music-ops` (Drum Domain Pack & deterministic transforms).*

---

## Quick Start & Development

Requires **Node.js >= 24**. **REAPER 7.x** (+ ReaImGui) and **ffmpeg** are needed for live DAW bridge, UI, and audio rendering workflows.

```bash
# Run all unit & Bridge ↔ Lua 5.4 E2E tests (56 tests)
npm test

# Symlink reaper/ Scripts & JSFX into your local REAPER resource directory
npm run reaper:install

# Inspect an existing .rpp project as lossless AMR text
npm run conote -- snapshot <project.rpp>

# Verify Codex OAuth audio probe payload offline (no credentials needed)
npm run p0:listen:codex -- --dry-run

# [Help Wanted] Run live GPT-6.3 Astra audio probes with your own quota:
npm run p0:listen:codex -- --transport sse         # ChatGPT/Codex OAuth quota
CONOTE_API_KEY=<key> npm run p0:listen             # OpenAI API Key (Files API / --inline)
```
