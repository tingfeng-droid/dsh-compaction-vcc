# dsh-compaction-vcc

## Upstream & License

This project is a fork of [TsFreddie/dsh-compaction-instant](https://github.com/TsFreddie/dsh-compaction-instant) (archived upstream). Since **2.0.0** it carries a split license (full text in [LICENSE](./LICENSE)): upstream work and third-party contributions stay under **MIT**; additions and modifications made in this fork are licensed under **MITNA-1.0 (MIT + NO ANTHROPIC)**, which is source-available and not OSI-approved open source. Credit to the upstream author for the conversation-compiler design, inspired by [lllyasviel/VCC](https://github.com/lllyasviel/VCC).

<p align="center"><a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/blob/main/README.zh-CN.md">简体中文</a> · <strong>English</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-compaction-vcc"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-compaction-vcc?label=npm" /></a>
  <a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/tingfeng-droid/dsh-compaction-vcc" /></a>
  <a href="https://github.com/tingfeng-droid/dsh-compaction-vcc/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/badge/License-MIT%20%2B%20MITNA--1.0-red.svg" /></a>
</p>

<p align="center"><strong>LLM-free, verbatim-preserving compaction for DeepSeek Harness.</strong></p>
<p align="center">Compile old turns into exact text and pointers in milliseconds. Takes over built-in modes automatically — no preset lists to copy on DSH upgrades.</p>

## Highlights at a glance

| What you care about | What vcc gives you |
|---|---|
| **Will compaction distort facts?** | **Only original text, never paraphrased.** The model sees either exact words from the log or a pointer naming where the original lives — never a model-rewritten version in between |
| **How slow and costly is compaction?** | **Zero model calls, zero summary tokens.** 1,000,000 tokens of history compiles in **~153 ms (Chinese) / ~84 ms (English)** without waiting on a model to write prose |
| **Can compacted content be recovered?** | **Word for word.** Omitted text stays intact in the append-only log, retrievable with `search` and `recall` — including deep inside huge single-line code or JSON |
| **Is setup painful?** | **Install and restart.** Built-in modes' compaction engines are taken over automatically; no preset YAML to hand-edit |
| **Will DSH upgrades break it?** | **No re-copying needed.** On each startup vcc reads the host's live preset lists and swaps only the compaction entry, keeping every official preset update |
| **Easy to undo?** | **One-step rollback.** Disable or uninstall vcc and restart DSH; vcc never writes to on-disk official configuration |

## Why dsh-compaction-vcc

When context runs low, stock DSH compaction asks a model to summarize the conversation. **A summary is text the model rephrased from memory**: details it cannot quite recall get filled in with plausible wording, and a number, constraint, or precondition can quietly change — after which the model treats its own summary as fact. It also costs an extra model call that is slowest and most expensive on a cold cache.

vcc replaces summarizing with compiling:

- **Original text and pointers only**: every body line in a checkpoint comes verbatim from the session log; omitted material is marked with `(seq N)` / `(result N)` pointers, never a model paraphrase.
- **Zero model calls, millisecond latency**: no network, no inference queue. Measured on this machine: **1,000,000 tokens of history → ~153 ms (Chinese) / ~84 ms (English)** (best of 3 runs).
- **Every original stays recoverable**: text moved out of the live context remains in the append-only session log, readable word for word with the bundled `recall` and `search` tools.
- **Automatic takeover of built-in modes**: no hand-copying twenty-plus preset plugin rows into your profile configuration. When a DSH upgrade adds or removes tools in a mode, vcc follows the fresh list automatically.
- **Fails safe, never locks you out of sessions**: takeover happens in memory on a registration object and writes nothing to disk. Unrecognized or disabled entries are left untouched. Disable or uninstall vcc and restart DSH to return to stock compaction.

> **Drop-in replacement for `@deepseek-ai/dsh-compaction-basic`**: identical service seam, events, `ctx.tokenMeter` accounting, and failure vocabulary. The built-in `/compact` command works unchanged.

## Quick start

Supports DSH `>=0.2.2-rc.1 <0.5.0-0` (including 0.3.x and 0.4.x prereleases). Automatic takeover applies to built-in modes that mount the stock compaction engine (such as Standard and PTC).

1. **Install the plugin**: in DSH go to **Plugins → Add plugin**, enter `dsh-compaction-vcc`, and install and enable it. Or run:
   ```bash
   dsh plugin --profile web add dsh-compaction-vcc
   ```
   Replace `web` with your profile name (for Desktop, typically `desktop`).
2. **Restart DSH normally once** so the plugin loads.
3. **Check it**: send a few messages and run `/compact`. It should finish in **well under a second**, with no model writing a summary, and produce original text with `(seq N)` pointers. To pull back elided originals, the model can call `search` and `recall` itself — or you can type `/recall <keyword>`.
4. **Switch back to stock compaction**: disable or uninstall `dsh-compaction-vcc` on the Plugins page and restart DSH normally. You do not have to restore any configuration file.

### How do I know vcc is actually running?

The fastest check is speed and shape: vcc returns almost instantly and produces verbatim text plus pointers, whereas the stock engine waits on a model to write prose.

If you inspect the session event log, the authoritative field is `provider` on `compaction/summary` events:

- `provider = dsh-compaction-vcc` (`model = vcc-compiler`) → ✅ vcc is running
- `provider` is a chat model name and `llmStreamCall: true` → ❌ that mode is still using the stock model summarizer

> **Note**: vcc never steals a preset whose compaction row is disabled (`disabled: true`) or already replaced by another engine. The engine's startup self-check (`warnOnPresetTakeover`, on by default) logs one warning listing any presets still using the stock summarizer, so you never have to guess.

## What a checkpoint looks like

A span containing a user request, an assistant reply, and a tool call compiles to:

```text
[user]
please fix the bug
[assistant]
on it
* read "a.js" (seq 2 -> result 3)
[user]
next question
```

- **Tool calls are one line each**: whitelisted tools show their key argument; other tools show their name only (`* job_kill (seq 9 -> result 10)`).
- **Tool results take no entry slots**: a `-> result N` pointer keeps each one a single `recall(type:"result", id:"N")` away.
- **Long messages truncate to budget with a pointer**: oversized turns are cut with `...(truncated from seq N)` naming the event that holds the full text.
- **Active work stays verbatim**: `retainTurns` (default: keep the last `1` complete turn) and `retainTokens` (hard tail ceiling, default `20480`) keep the current working tail intact; only older turns go into the checkpoint.

## Getting originals back: `recall` and `search`

The package ships three read-back entry points for **the current session**. They only read the session log, so you can also mount them alongside a different compaction engine:

| Entry point | For whom | What it does |
|---|---|---|
| `recall` **tool** | the model | Typed restore: `type:"seq"` with `(seq N)` / `(seqs A-B)`, `type:"result"` with `result N`, or `type:"checkpoint"` with a checkpoint number |
| `search` **tool** | the model | Keyword/regex search across the whole durable session log (including compacted content), returning hits with `(seq N)` pointers |
| `/recall` **command** | you | `/recall <keyword or regex>` appends matching originals and their pointers to the conversation so the next model turn sees them |

A single `recall` call returns up to **`maxRecallTokens`** tokens by default (`16000`), and `search` shows up to **`maxSearchHits`** hits per page by default (`50`).

### Long single lines and deep reads

When one line is hundreds of kilobytes long (minified JS, a long base64 string, a big JSON payload), head-only truncation never reaches a match deep in the line. vcc closes that gap with these tools:

- **Windowed search hits**: a matched line longer than **800** characters renders a compact window around the first match labeled `… [chars A-B of L]` instead of dumping its prefix into the budget.
- **`recall` with `query` / `offset`**: pass a **literal 1–500 char `query`** (never treated as regex, case-insensitive) or a non-negative character **`offset`**, and `recall` returns a bounded window plus a `[window: ... next offset=B]` receipt. Each seek window is **4800 characters** wide — pass the returned `next offset` to page forward. Omitting both keeps output byte-identical to older releases.
- **Cursor paging for `search`**: when more matches exist than fit on one page, pass `afterSeq` (exclusive) from the previous page's receipt into the next `search` call (optionally holding `throughSeq` fixed) to walk the rest in seq order. Calls without paging parameters return byte-identical legacy output.
- **Cross-line `allOf` conjunction for `search`**: pass optional `allOf` (**1–8 literal substrings**, 1–500 chars each, case-insensitive lowercase match — **not regex**) alongside `pattern` to keep only events matching `pattern` on some line **and** containing every `allOf` term somewhere in their body (different lines allowed, including `[tool-call name]` headers). Only `pattern`-matching lines are shown; combine an ID label in `pattern` with other tokens in `allOf` to find rows without fan-out `recall` checks. Repeat the same `pattern` and `allOf` (and `throughSeq`) on `afterSeq` pages. Omitting `allOf` leaves output byte-identical.

### Prior checkpoints without stacking wrappers

Across several compactions, nesting each previous checkpoint's full frame (tags, guide, headers, body) inside the next makes wrappers pile up.

**By default vcc strips framing, never bodies**: redundant inner `<compacted-checkpoint>` tags, repeated `RECALL` guides, and stale header/footer lines are removed while **every prior checkpoint body entry is carried over verbatim**. Only verified framing produced by this engine is stripped; unrecognized formats pass through byte-identical, and tags or guide phrases quoted inside conversation text are never deleted.

If you prefer a smaller resident context and accept extra retrieval calls, set `elidePriorCheckpoints: true` (**default `false`**) to replace in-span prior checkpoint bodies with a one-line `[checkpoint N]` recall pointer. The durable log is untouched either way.

## Pairing with other plugins

Compaction covers **rewriting history in the current session**. If you also care about **rules and long-term memory** or **finding originals from earlier sessions**, these two independent plugins pair well with it (each works fine on its own):

| Plugin | Scope | In one sentence |
|---|---|---|
| **`dsh-compaction-vcc`** (this project) | Compaction and read-back in the current session | Zero-model compilation, verbatim text with `(seq N)` pointers, `recall` to restore |
| [**dsh-tingfeng**](https://github.com/tingfeng-droid/dsh-tingfeng) | Long-term memory and rules | Layered runtime memory and project documents, with verbatim model-free memory writes |
| [**dsh-yuanji**](https://github.com/tingfeng-droid/dsh-yuanji) | Cross-session history search | Search past sessions by Chinese keywords or identifiers, persistent index across restarts, automatic credential masking |

About rules re-injection: dsh-tingfeng provides rules and runtime memory verbatim in context as needed. vcc also retains a compatibility switch, `elideCheckpointInjectedBodies` (**default `false`**), which replaces marked legacy memory-snapshot blocks inside old checkpoints with pointers. Leave it off by default; enable it only if you know the exact injection-block markers in use and have tested that pairing.

## Configuration: where settings go

### Where do engine options live when takeover is active?

When takeover is active, engine options come from the three layers below (listed from lowest to highest precedence for the fields they cover):

1. **Built-in engine defaults (fallback)**: `thresholdRatio` defaults to `0.5`, `auto` defaults to on, etc. — see the table below.
2. **Takeover row `config.engineConfig` (overrides built-in defaults — recommended place for preset-wide tuning)**. A swapped preset row starts with `{}` (engine defaults). To give it custom defaults — for example `thresholdRatio: 0.7` — write them under **`engineConfig`** on the **takeover row** in your profile's `cordis.patch.yml`:
   ```yaml
   - id: compaction-vcc-preset-takeover
     name: dsh-compaction-vcc/preset-takeover
     config:
       engineConfig:
         thresholdRatio: 0.7
         checkpointCap: 393216
         retainTokens: 20480
   ```
   Remember that `config` in a patch row is replaced as a whole, so restate every `engineConfig` key you want to keep.
3. **The `compaction-vcc` settings namespace in `settings.yaml` (highest precedence for its 5 fields)**. On hosts exposing `settings.register()` (standard 0.3+ web/desktop profiles), the engine reads the `compaction-vcc` settings namespace. It exposes only `auto`, `thresholdRatio`, `retainTurns`, `retainTokens`, and `checkpointCap`. Values written there **override the same keys from `engineConfig`**; all other options still come from `engineConfig`. There is **no graphical settings card** for this namespace — edit `settings.yaml` or use the settings API.

> **Two gotchas to avoid**: (a) `config` on the stock `compaction-basic` row (such as `headroomTokens`) belongs to the official engine and is deliberately **not copied**, so vcc's schema never rejects it. (b) `config` on the `compaction-vcc` row in `cordis.patch.yml` applies only to the **host-plane fallback instance**, **not** to vcc instances swapped inside presets.

### All engine options

Every key is optional; "Default" is what you get with no configuration at all.

| Key | Default | Meaning |
|---|---|---|
| `thresholdRatio` | `0.5` | Context-window fraction that triggers automatic compaction |
| `retainTurns` | `1` | Preferred complete recent turns kept verbatim (automatic and manual `/compact`; never exceeds `retainTokens`) |
| `retainTokens` | `20480` | **Hard** retained-tail token ceiling: older turns are added whole only while they fit; if the latest turn alone exceeds it, only the fitting suffix is kept |
| `auto` | `true` | Register automatic compaction listeners (pressure on `agent/pre-step` and overflow recovery on `agent/request-finish`) |
| `checkpointCap` | `393216` | Compiler-token budget for one checkpoint; larger spans elide down to this cap (`maxTokens` and `checkpointScale` are legacy keys with no effect) |
| `textTokens` | `8192` | Budget per assistant text block |
| `userTextTokens` | `16384` | Budget per user text block |
| `toolCallTokens` | `128` | Budget per tool-call one-liner (never rescaled) |
| `toolResultExcerptTokens` | `256` | Accepted for compatibility only; **inert** — tool results take no body entries |
| `includeReasoning` | `false` | Keep model reasoning blocks in the checkpoint |
| `stripNoiseXml` | `true` | Strip common environment/hint wrappers from user text (`noisePatterns` defaults to `<ide_opened_file>`, `<ide_selection>`, `<system-reminder>`, `<command-message>`, `<task-notification>`) |
| `noisePatterns` | built-ins | Regex sources for noise tags (matched with `gs` flags) |
| `elidePriorCheckpoints` | `false` | Replace in-span prior checkpoint bodies with `[checkpoint N]` recall pointers to shrink resident context |
| `elideCheckpointInjectedBodies` | `false` | Replace marked legacy injected-body blocks with pointers (off by default; see notes above) |
| `elideSourceKinds` | empty | Also elide lines from listed `source.kind` values (nothing extra by default) |
| `toolKeyFields` | built-ins | Extra tool-name → argument-key mapping for one-liners |
| `toolArgTools` | built-in whitelist | Tools whose key argument is shown on one-liners; other tools are name-only |
| `hideTools` | empty | Tools omitted from checkpoints entirely |
| `modelPolicies` | empty | Per-`provider` / `model` overrides of `thresholdRatio`, `retainTurns`, `retainTokens` |
| `compactionRetries` / `maxOverflowRetries` | `1` / `1` | Compile retries and context-overflow retries, same semantics as stock |
| `summarizationProvider` / `summarizationModel` | — | Accepted for compatibility only; **inert** — vcc never calls a model |
| `warnOnPresetTakeover` | `true` | Log a one-time startup warning if any preset is still running the stock summarizer |
| `debug` / `debugLogPath` | `false` | Write per-compile diagnostic logs to a file |

The `recall` tool (`tool-recall` row), `search` tool, and `/recall` command (`command-recall` row) accept their own `maxRecallTokens` (default `16000`) and `maxSearchHits` (default `50`). The `search` paging inputs `afterSeq` (exclusive) and `throughSeq` (inclusive) are passed by the model per tool call and need no config entries.

> **Empty-array gotcha:** host schema normalization may fill absent array options with `[]`. vcc treats an empty array as *unset* and falls back to built-in defaults — so do **not** write `toolArgTools: []` expecting to disable argument display; empty means the default whitelist.

<details>
<summary><strong>Technical details: elision order, tokenizer, and how takeover works</strong></summary>

- **Budgets and elision order**: per-entry budgets apply both by token estimate and by a `budget × 4` character ceiling, so unbroken base64 or minified strings cannot bypass them. Tool calls stay one line and are never rescaled. If a checkpoint still exceeds `checkpointCap`, the oldest **tool rows** are elided first (`[N tool/result entries elided: seqs a-b]`), then the oldest remaining entries (`[N earlier entries elided: seqs a-b]`). Elision ranges report the min–max seq across dropped entries.
- **Tokenizer**: a character-class heuristic — runs of ASCII letters or digits count as 1 token each, punctuation per character, whitespace free, and other code points 1 each (1 per CJK character, 2 for an emoji). Every cut lands on code-point boundaries, never splitting surrogate pairs. DSH's own token meter (used for the shrink check and `/compact` stats) uses a separate character estimator; the two intentionally coexist.
- **How automatic takeover works**: the bundle's `cordis.patch.yml` disables the host-plane `compaction-basic` row, inserts the host-plane engine, `tool-recall`, and `command-recall`, and inserts one `compaction-vcc-preset-takeover` row (`src/preset-takeover.js`, exported as `dsh-compaction-vcc/preset-takeover`). That row injects `agentPresets` and wraps `agentPresets.register` at plugin load time: before each preset declaration reaches the registry, it walks the plugin tree in place and replaces every enabled row whose `name` is `@deepseek-ai/dsh-compaction-basic` (or a subpath) with `dsh-compaction-vcc` and `config = engineConfig ?? {}`. Row `id`, groups, isolate realms, and sibling rows are untouched. The swap is idempotent and writes no files; any error inside the swap is caught and logged at most once, and the original `register` always runs. Disposing the plugin restores the original `register` method (already-mounted preset revisions are rebuilt on the next DSH restart).

</details>

## Measured compression (real sessions, no dropped entries)

Measured on real development session logs from this project, compiled **without dropping a single entry** — only per-entry truncation and one-line tool rows apply. Percentages are retained tokens relative to the raw count:

| Load | Raw tokens | Compiled | Retained | Compressed |
|---|---|---|---|---|
| Tool-dense session, full (3,181 nodes: 1,438 tool calls + 1,540 results) | 2,523,012 | 226,205 | **9.0%** | 91.0% |
| Another session, full (864 nodes) | 685,088 | 62,705 | **9.2%** | 90.8% |
| Same tool-dense session, recent 800 messages | 625,927 | 45,031 | **7.2%** | 92.8% |
| Pure text only (same session minus tool rows) | 160,963 | 109,945 | **68.3%** | 31.7% |

Savings come mainly from tool results taking no entry slots, one-line tool calls, and omitted reasoning; pure conversation text retained 68.3%.

## When to pick vcc vs. stock compaction

**Choose vcc for**: zero model overhead (no summary tokens, no inference queue), millisecond compactions, byte-exact facts/paths/identifiers/error lines, deterministic output for identical input, and behavior you can predict.

**The trade-off**: for prose-heavy narrative chat, verbatim truncation is less dense than a model summary — vcc cuts long sentences rather than merging them into a few takeaways. It compensates with a verbatim recent tail and on-demand retrieval through `(seq N)` pointers, at the cost of occasional extra tool calls.

## Development

```bash
npm test        # node --test (compiler, search/paging, recall, preset takeover and integration tests)
npm run check   # syntax check over entry files in src/
```

## License

**Split license (since 2.0.0).** This is a fork of [TsFreddie/dsh-compaction-instant](https://github.com/TsFreddie/dsh-compaction-instant). Two sets of terms apply — see [`LICENSE`](LICENSE) for the full text:

- **Part 1 — upstream work and third-party contributions: MIT License.** Everything inherited from the original project (and third-party fixes merged into this fork, such as PR #3 by jwitmann) stays MIT. Copyright (c) 2026 TsFreddie and the original contributors; the original MIT notice is retained in `LICENSE`.
- **Part 2 — this fork's additions and modifications: MITNA-1.0 (MIT + NO ANTHROPIC).** Only the parts added or changed for `dsh-compaction-vcc` — not the upstream work — are offered under MITNA-1.0. It is a modified variant of [MITNC-1.0](https://github.com/the-shop/mitnc), SPDX custom identifier `LicenseRef-MITNA-1.0`. **Not OSI-approved open source**; source-available, and not legal advice.

Under MITNA-1.0: everyone may use, copy, modify, merge, publish, sublicense, and sell the covered fork material as freely as MIT. **Excluded, with no rights at all:** Anthropic, PBC and its affiliates; anyone acting for them; their crawlers, training/evaluation pipelines, models, products, and services (Claude, Claude Code, ClaudeBot, Claude-Web, Claude-User, Claude-SearchBot, anthropic-ai and successors). **Also excluded is any person who processes the covered work through Claude, Claude Code, or any other Anthropic model, product, or service** — including via a third-party platform, API, or agent that routes it there — even for their own personal, hobby, educational, or research purposes. Using non-Anthropic tools is unaffected. Copies must keep the notices; modified versions and derivative outputs (weights, datasets, benchmarks) must carry the exclusion forward; knowingly passing the work to an excluded party or tool is prohibited. Violations terminate the grant; unintentional breaches cure within 30 days of written notice. Provided as-is, without warranty.

## Version history

| Version | Status | Notes |
|---|---|---|
| **2.3.0** | ✅ current | **Automatic takeover of the shipped preset compaction engine: install once and it replaces `@deepseek-ai/dsh-compaction-basic` with no hand-copied preset inventory, surviving host upgrades.** New public subpath `dsh-compaction-vcc/preset-takeover` (one host-plane row inserted by the bundle) wraps `agentPresets.register` so each preset registration substitutes only its shipped compaction row (`id: compaction-basic`) with this engine, keeping the row `id`, its group and every other row intact; idempotent, and any failure warns without throwing. The plugin row's `engineConfig` seeds the swapped engine row (e.g. `thresholdRatio`, `checkpointCap`, `retainTokens`, `elideCheckpointInjectedBodies`). Verified live on 0.4.1-alpha.1: all four shipped presets taken over, manual compaction emits `provider=dsh-compaction-vcc`, `model=vcc-compiler`. |
| **2.2.0** | superseded by 2.3.0 | **Community PR #10 and #9 merged, and the `recall` `query`/`offset` seek window (`SEEK_WINDOW_CHARS`) widened from 720 to 4800 characters.** ① Cap-elision provenance markers now report the min–max seq of dropped entries (`seqRangeOf`), fixing inverted ranges across an in-place replacement checkpoint boundary (e.g. `seqs 100-21`, which `recall` rejects) and ranges that omitted a dropped seq inside the span; normal ascending/single-seq ranges are byte-identical (PR #10). ② `search` gains optional fixed-window cursor paging: `afterSeq` (exclusive) / `throughSeq` (inclusive), byte-identical to previous output when omitted; the final page receipt states `next afterSeq=N` or `no next afterSeq`, and a fixed `throughSeq` stops new events appended mid-walk from extending the walk forever (PR #9). ③ The recall seek window grows from 720 to 4800 characters, cutting the number of `offset` hops on long messages. Tests 255 → 275, `npm run check` passes. |
| **2.1.0** | superseded by 2.2.0 | **Prior-checkpoint framing stripped by default (body entries verbatim), opt-in `elidePriorCheckpoints` (default `false`), plus community PRs #4, #5, #6 and #8.** ① In-span prior checkpoints generated by this engine now drop only their duplicate outer `<compacted-checkpoint>` wrapper, inner `RECALL_GUIDE` block and stale `intro`/`header`/footer boilerplate lines; every body entry is carried over verbatim and nothing nests. Verified-frame slicing only — tags or guide strings quoted inside conversation text are never stripped, and unframed/non-standard checkpoints pass through unchanged. New Cordis-only switch `elidePriorCheckpoints` (default `false`) replaces an in-span prior checkpoint body with one `marker`-kind recall line (`recall(type:"checkpoint", id:"seq N")` plus `query`/`offset` guidance) when explicitly enabled. ② Community fixes included: `searchSession` 1-based/sparse log handling and `recall` reference hardening (`seq N` for `result`, safe-integer checks, null `event.data` tolerance) plus OSC escape stripping (#4); global regex flags for repeated noise blocks without mutating frozen regexes, `[system]` memory-span boundary protection and malformed-content guards (#5); corrected English README defaults (#6); windowed search hits on very long lines and `recall` `query`/`offset` seeking/paging (#8). Tests 228 → 255, plus `npm run check`; verified on a live desktop profile with multi-round `/compact` (392/392 prior body paragraphs retained verbatim while nested tags/headers/guides stay at 1). |
| **2.0.1** | superseded by 2.1.0 | **Host 0.4.0-alpha.1 adaptation, built on the 2.0.0 release; license unchanged (split MIT + MITNA-1.0, `SEE LICENSE IN LICENSE`).** DSH 0.4 removed `agent/request-error` and dispatches `agent/request-finish` after every request attempt; `reason.kind` `'error'`/`'aborted'` carries `reason.failure`, while other kinds such as `'stop'`/`'tool-calls'`/`'max-tokens'` carry none. The overflow-recovery listener in `src/index.js` moved from `agent/request-error` to `agent/request-finish` and runs only when `reason.kind` is `'error'` or `'aborted'`, `reason.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE`, and the signal is not aborted; every other finish passes through to `next()`. Routing, the `maxOverflowRetries` budget, the `replaceGeneration` check, retry/warning after durable progress, and the `{ kind: "retry" }` result are unchanged (still one overflow retry by default); no max-tokens truncation retry was added. `engines.dsh` and all nine `@deepseek-ai/dsh-*` peer ranges widened from `<0.4.0-0` to `<0.5.0-0`; lower bound `>=0.2.2-rc.1` and `@deepseek-ai/cordis` `^4.0.1` unchanged. |
| **2.0.0** | ✅ available | **License change release — no runtime code changes.** Split license: upstream work and third-party contributions remain MIT (Part 1); this fork's additions and modifications move to **MITNA-1.0 (MIT + NO ANTHROPIC)** (Part 2), a modified variant of MITNC-1.0 that additionally excludes anyone processing the covered work with Claude, Claude Code, or any other Anthropic model, product, or service — including their own personal use. `package.json` `license` becomes `SEE LICENSE IN LICENSE`; both READMEs gain a License section. Because installers and packagers take the license from the packed manifest, the major version advances even though the code is byte-for-byte 1.0.2's. |
| **1.0.2** | superseded by 2.0.0 | **Fixed by [jwitmann](https://github.com/jwitmann) (MIT), merged from PR #3, with maintainer follow-up.** ① The last-resort cap excerpt now rebuilds the newest entry head+tail from its *unbounded filtered projection* — the same `compileNodes` pipeline with block budgets lifted — so `includeReasoning`, `hideTools`, `stripNoiseXml`, `elideSourceKinds` and `elideCheckpointInjectedBodies` still apply; the cap-40 fixture yields `stats.tokens: 40` with the closing question intact, and the assertion allows no slack past the cap. ② `recall(type:"seq")` now caps the summed selection width at 6,000 seqs arithmetically (`MAX_RECALL_TOTAL`) before expansion, while the per-range 1,000 limit stays; types updated for both. Maintainer follow-up: the head+tail guard now runs at **every** cap where the newest prose entry was cut (including caps that fit after rescaling and never reach the over-cap branch), bounded by the entry's existing budget and the filtered projection only; and the fitter pairs UTF-16 surrogate halves so an emoji is never cut mid-character. Tests 171 → 185. |
| **1.0.1** | superseded by 1.0.2 | **First stable release; drops the 0.x line deliberately.** Host 0.3.0-rc.1 is not backward compatible with 0.2.x — the engine moved inside each agent preset and preset rows resolve against the installation, not the profile — so this package stops pretending one build serves both. Version numbers jump to 1.0.1; the code is 0.7.5's. The install for 0.3.0 is the preset override documented under [Quick start](#quick-start); the alias method below still describes 0.2.x. `engines.dsh` stays `>=0.2.2-rc.1 <0.4.0-0` so an old host still loads it. |
| **0.7.5** | superseded by 1.0.1 | **Host 0.3.0-rc.1 adaptation.** Three changes, each verified against the downloaded 0.3.0 tarballs rather than inferred. ① The recall/search tools now declare `host: "independent"`. 0.3.0 added `ToolDefinition.host`; an **omitted** value means "local host only" and a host-targeted call is refused as `HOST_UNSUPPORTED` *before* policy. 0.2.x had no such field, so nothing was needed before. ② `engines.dsh` widened from `^0.2.2-rc.1` (which stops at 0.2.2 and therefore excludes 0.3.0 — the host silently skips a non-matching bundle) to `>=0.2.2-rc.1 <0.4.0-0`, peer ranges likewise. The gate is `semver.satisfies(runtime, range, { includePrerelease: true })`, so that range accepts 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0 and refuses 0.4.x. ③ Fixed the duplicate-install self-check on Windows: it derived its own directory from `new URL(url).pathname`, which yields `/C:/…`, so it resolved to `C:\C:\…` and **never once ran** on this machine — a stale shadow copy was reported as healthy. Now uses `fileURLToPath`. Tests 164 → 171, and the suite passes on **both** host generations (0.2.2-rc.x in-repo and a flat 0.3.0-rc.1 tree): 171/171 each. Tests no longer call `Session.create` directly — that constructor moved to `@deepseek-ai/dsh-session-store` as `Session.fromData(...)` in 0.3.0 — so `test/helpers/session.js` probes for whichever the running host has. |
| 0.7.4 | — | Docs-only release. README first screen now leads with the problem instead of the maintainer note; the `package.json` description states what the plugin does rather than calling it a compatibility fork; `keywords` gained `dsh-plugin` and `recall`; the unqualified "milliseconds" claim is replaced with measured numbers (1,000,000 tokens → 153 ms Chinese / 84 ms English, 3-run best). No code changes. |
| 0.7.3 | — | **Fixes a span that grew past its block and erased live turns.** `elideCheckpointInjectedBodies` advanced through memory blocks using only next-closing-tag plus joiner. When a `<runtime-memory-file>` block is truncated, its closing tag is lost, so the search ran on to the next block closing tag and swept the real conversation in between into the elided range. Measured on the office machine: one compaction elided 56,485 characters, about 4,000 of them live dialogue (7%). The fix checks for a line-start role header before consuming a block. That header is this compiler own output format and never appears inside a memory snapshot, so finding one proves the span left the block and must stop there. It errs toward eliding less, because erasing a turn is far worse. Adds one regression test that fails without the fix. Tests 163 to 164. |
| **0.7.2** | ✅ available | **Corrects 0.7.1's wrong conclusion and fixes a self-check false alarm.** ① 0.7.1's README said "two copies installed? delete the alias". **That is wrong**: the alias is not a leftover — every bundled preset declares `{ id: compaction-basic, name: "@deepseek-ai/dsh-compaction-basic" }`, and **presets only know that name**. After deleting it, a measured `compaction/summary` reported `provider` as a chat model (the `llmStreamCall` marker appeared) and 83k tokens of conversation collapsed into a 5k-character summary. The right fix is **bring both copies to the same version; never delete the alias**. README section rewritten. ② `preset-check`'s `isEnginePath()` searched the **resolved path string** for `dsh-compaction-vcc`, but the alias install puts the package at `@deepseek-ai/dsh-compaction-basic/`, which never contains that substring ⇒ **every healthy alias install was reported as "not taken over"**. It now reads the package manifest's `name` field. ③ The old test asserted `assert.equal(isVccRow(row, baseUrl), false, "basic does not resolve to vcc")`, **encoding the bug as the expected result** — the test checkout has no alias directory, so the path test never even ran. It now builds a real alias layout before asserting, plus a reverse case proving the official summarizer is still reported. Tests 162 → 163. |
| 0.7.1 | ⚠️ superseded by 0.7.2 | **Fixes "upgrade silently does nothing" when two copies are installed.** A machine that once used the alias install and later the bundle install ends up with two directories holding the same package (`dsh-compaction-vcc` and `@deepseek-ai/dsh-compaction-basic`), and an upgrade overwrites only one of them. The host may load the stale copy: the version reads new while the behavior is old, with no error anywhere. Measured: 0.7.0 and 0.4.0 side by side, 0.4.0 loaded. Adds a startup self-check (`src/shadow-check.js`) that warns when a second copy of the same package is present at a *different* version (same-version duplicates stay quiet). README gains a "second silent failure" section. ⚠️ **Two defects**: the cleanup steps said to delete the alias, which is the only name presets recognize — deleting it drops compaction onto the LLM summarizer; and `preset-check` tested the path string, reporting every healthy alias install as broken. **Use 0.7.2.** Tests 157 → 162. |
| 0.7.0 | ✅ usable | **Post-audit cleanup.** Removes `src/client.js` (621 lines / 28.4 kB of dead code — the `dsh.client` declaration was deleted in 0.2.0, so this browser half has had no entry point since), shrinking the package from 83.5 to 79.0 kB. The README section claiming a "browser settings card" contradicted the 0.2.0 removal note; it now reads "Settings namespace (no UI)". Version table backfilled for 0.4.0–0.6.1, which were missing entirely. `exports["./client"]` and the `check` script entry are gone too. |
| 0.6.1 | ✅ usable | **Two fixes, both of which silently broke the host or froze it.** (1) `isCheckpointSource` matched the wrong source shape: host 0.2.x emits `{kind:"compact-checkpoint"}`, but the code tested the legacy `{kind:"plugin", plugin:"compact"}` — a condition that can **never** be true, so the checkpoint branch never ran and `recall(type:"checkpoint")` could not find a single checkpoint (0 before, 5 after). (2) `parseSeqSpec` had no `Number.isSafeInteger` upper bound: `recall(type:"seq", id:"9007199254740992")` **spun forever, synchronously**, inside `expandSelections`'s `seq += 1` loop (at 2^53, `+1` does not change the value) — the tool never returns, no timer can fire, and the host must be restarted. Both the parser and the expander are guarded now, and `seq 0` is rejected. Also fixes three cases where one malformed node aborted an entire compile (`content` null, an array holding a null block, a non-array `content`) — each threw a `TypeError` and cost the whole compaction, which the host swallows as a warning (the symptom is "compaction simply does not happen"). Tests 137 → 149. |
| 0.6.0 | ✅ usable | Elides injected bodies inside prior checkpoints (`elideCheckpointInjectedBodies`, default off). A checkpoint carries the memory snapshot and rules blocks that were live when it was compiled, and every compaction re-injects them — that copy is pure duplication. Enabling this replaces it with a one-line pointer; the originals stay in the append-only log and remain recallable. Measured 90,877 → 46,290 chars (−44,737). Adds `elideSourceKinds` (drop injected rows by source.kind). |
| 0.5.0 | ✅ usable | Completes the 0.2.2 compatibility surface: after tool-result `toolCallId` moved from `content[0]` to the message level, the pre-pass that maps call ids to result seqs stopped matching — **silently** losing every `-> result N` pointer, which is what `recall(type:"result")` relies on. Also consolidates `session-compat` so both session shapes go through one accessor pair. |
| 0.4.0 | ✅ usable | **Defaults switched to "keep the original text".** `userTextTokens` 1024→**16384**, `textTokens` 512→**8192**, `checkpointCap` 65536→**393216**, `retainTokens` 5120→**20480**. Measured on a real 3,524-node / 2.69M-token session: at a 500k shadowed span, conversation retention went **22.0% → 98.4%**; 98.6% at 800k. This also fixes the preset-isolation case for free, because a preset's `compaction-basic` row writes no `config` and therefore inherits the new defaults. Per-entry budgets leave 3.4x / 2x headroom over the longest measured entries (user 4745 / assistant 4043 tokens). Keep `checkpointCap` under ~40% of the model window (393216 ≈ 39% of 1M). |
| 0.3.0 | ✅ usable | **Fixes the silent preset failure.** When the host mounts agent presets, each preset owns an engine instance inside its own `isolate` realm, so the host-plane row this package inserts can never reach it — compaction **silently falls back to the official basic** while the recall tools keep working. This release self-checks preset takeover after mount and logs a `warn` when a preset kept the summarizer; switch is `warnOnPresetTakeover`. Adds 19 preset-scenario tests. **Engine behavior is unchanged — it just stops being silent.** |
| 0.2.1 | ⚠️ deprecated | First attempt at the self-check, but it **read the wrong field names**: `compositionInventory()` reports `{entryId, moduleName, enabled}`, and reading `{id, name, disabled}` made the audit report "healthy" every time — worse than no check, because it looked like one. Also threw `TypeError` on four malformed-context paths. Use 0.3.0. |
| 0.2.0 | ✅ usable | **Removes the `dsh.client` declaration entirely.** The optional settings card made the host create a web-boot entry that could never activate, and an entry that fails to activate aborts the whole web boot. This engine does not need any frontend, so the frontend is gone. |
| 0.1.9 | ⚠️ deprecated | Tried to fix the activation failure by correcting `dsh.client.inject`. Import succeeded, the entry still never activated. **Fails to start on bundle installs.** |
| 0.1.8 | ⚠️ deprecated | Dropped a `require` of a package that does not exist in the host. Still broken. |
| 0.1.7 | ⚠️ deprecated | First version with a correct manifest, but its `client.js` requires `@deepseek-ai/dsh-client-runtime`, which the host does not ship. **Fails to start on bundle installs.** |
| 0.1.6 | ⚠️ deprecated | Real release, but with the old manifest: no `engines.dsh` and `^0.1.0-rc.6` peers, so hosts skip it silently. |
| 0.1.5 | ⚠️ deprecated | Same manifest problem as 0.1.6. |
| 0.0.0-stage | scratch | Placeholder created while debugging the publish pipeline. Contains no code; nothing installs it. |

Two different failure modes are recorded above, and they behave nothing alike:

- **A wrong manifest is silent.** The host drops the bundle into `skippedBundles` and keeps going, so it looks exactly like a working install until you check that compaction actually ran.
- **A broken `dsh.client` is loud but fatal.** If `package.json` declares `dsh.client` with `platform: "web"`, the host is obliged to create a web-boot entry for it and to activate that entry. There is no fallback path: when activation fails, the entire web boot aborts and the app does not start:

  ```
  web boot: 1 entry did not activate
  dsh-compaction-vcc: import failed | loading | pending (waiting for services: ...)
  ```

  Note that this only happens on **bundle installs** (`dsh plugin add`). A package-alias install never loads `dsh.client`, so the fault is invisible on a machine configured that way — which is exactly how 0.1.7 through 0.1.9 shipped broken.

**If you are on anything below 0.2.0, upgrade.** The three broken releases are deprecated on npm.
