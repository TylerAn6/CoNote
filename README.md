# CoNote

Agent-native music co-writing inside REAPER, powered by the [iKi](https://github.com/irorange27/iKi) agent harness.

> Not another MCP that pokes at a DAW. The goal is an **ADE inside the DAW**:
> REAPER edits and renders, iKi runs the agent, and CoNote is the **score-level
> semantic layer** in between — plus the conversation and review UI inside REAPER.

The agent is a **co-author with equal standing**, not a suggestion box. It can
transcribe, compose, play a demonstration itself, and teach. A human can be its
collaborator or its student.

## Why

Existing DAW MCP servers are inefficient for a structural reason: tool
granularity is too fine (one call, one change), there is no state, no audio
channel, and they return raw JSON. The problem is tool design, not the transport.
CoNote attacks those four points.

## Design at a glance

- **AMR (Agent Music Representation)** — a compact text format that round-trips
  REAPER MIDI losslessly, with a stable ID per note. Edits are patch operations by
  ID, so an agent turn is a minimal diff you can review.
- **Three layers of context** — L1 symbolic (AMR, cheap and exact, sent as an
  incremental `<system_reminder>`), L2 auditory (`listen` renders and feeds audio
  to the model on demand), L3 live (ring buffer for "listen to what I just played").
- **Takes are version control, not permissions** — an agent proposal lands as a
  new take beside yours; flipping takes is the A/B comparison, and it doubles as
  the teaching material.
- **Every AI write is one undo block** — a single Cmd+Z reverts a whole step.

Read [`docs/architecture.md`](docs/architecture.md) for the full proposal.

## Measured, not assumed

The parts of this design that could be wrong were tested first. See
[`docs/p0-findings.md`](docs/p0-findings.md).

| Question | Result |
|---|---|
| Does AMR round-trip REAPER MIDI losslessly? | **Yes** — 249 notes, 43 controller events, byte-for-byte identical; projects rebuilt from AMR text alone render **bit-identical audio** |
| Can rendering be scripted fast enough to be a test loop? | **Yes** — fixed ~1.1s per render (launch + load), ~14ms/bar marginal (~140x realtime); shadow instances render concurrently without disturbing the UI |
| Can audio reach the model? | **Probe ready, unmeasured** — blocked on an API key. This is the one open door in P0 |

## Repository layout

```
packages/amr/      AMR ⇄ REAPER MIDI, lossless, with tests
packages/rpp/      .rpp parse/serialize/edit — byte-exact round-trip
packages/bridge/   local transport between the REAPER extension and the agent
packages/mcp/      stdio MCP server exposing the daw.* tool surface
reaper/            Lua scripts and JSFX that live inside REAPER
spikes/            the P0/P1 risk probes and their recorded output
docs/              architecture proposal and measurement notes
```

## Status

P0 risk validation is largely done. P1 (minimum loop: write and transcribe) has
the extension-independent half working — `.rpp` read/write, AMR snapshot, patch
write-back, and the `conote snapshot | edit | render` CLI. The REAPER extension,
`listen`, and `transcribe` are next.

## Development

```bash
npm test                 # AMR / RPP / bridge / MCP unit tests
npm run reaper:install   # symlink reaper/ into the REAPER resource directory
npm run conote -- snapshot <project.rpp>
```

Requires Node >= 24. REAPER 7.x for anything touching the DAW.
