/**
 * Unit tests for the deterministic VCC-style region compiler.
 * @module dsh-compaction-vcc/test/compiler
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NOISE_PATTERNS,
  compileNoisePatterns,
  compileNodes,
  compileRegion,
  countTokens,
  estimateDeepSeekTokens,
  excerptToolResult,
  frameCheckpoint,
  isCheckpointSource,
  isCjkChar,
  joinCompiledEntries,
  oneLineArg,
  parseToolArguments,
  pickToolKeyArg,
  projectToolResultText,
  sanitize,
  stripNoiseXml,
  tokenize,
  truncateTokens
} from "../src/compiler.js";

const CONFIG = {
  maxTokens: 8192,
  textTokens: 512,
  userTextTokens: 1024,
  toolCallTokens: 128,
  toolResultExcerptTokens: 256,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  toolKeyFields: {},
  toolArgTools: ["read", "write", "edit", "glob", "grep", "bash", "shell", "web_search", "skill", "subagent", "subagent_fork", "ralph", "workflow"],
  hideTools: []
};

test("tokenize splits character classes like VCC", () => {
  assert.deepEqual(tokenize("let x = 42;"), ["let", " ", "x", " ", "=", " ", "42", ";"]);
  assert.equal(countTokens("let x = 42;"), 5);
  assert.equal(countTokens(""), 0);
});

test("sanitize strips ANSI and control bytes", () => {
  assert.equal(sanitize("a\x1b[31mred\x1b[0m\u0007b"), "aredb");
  assert.equal(sanitize("a\r\nb"), "a\nb");
  assert.equal(sanitize(undefined), "");
});

test("truncateTokens keeps original tokens and adds provenance", () => {
  const short = truncateTokens("one two three four five", 3, "seq 7");
  assert.equal(short.text, "one two three...(truncated from seq 7)");
  assert.equal(short.truncated, true);
  const intact = truncateTokens("one two", 3, "seq 7");
  assert.equal(intact.text, "one two");
  assert.equal(intact.truncated, false);
});

test("truncateTokens enforces the character-density ceiling on token runs", () => {
  const blob = "B".repeat(4000);
  const out = truncateTokens(blob, 100, "seq 9");
  assert.ok(out.truncated);
  assert.ok(out.text.length <= 400 + 32); // 100 * 4 chars + note
  assert.match(out.text, /\.\.\.\(truncated from seq 9\)$/);
});

test("stripNoiseXml removes configured wrappers and unwraps command tags", () => {
  const text = "keep me <system-reminder>drop this</system-reminder> tail <command-name>x</command-name><command-args>y</command-args>";
  const stripped = stripNoiseXml(text, CONFIG.noisePatterns);
  assert.equal(stripped, "keep me  tail xy");
});

test("stripNoiseXml strips every repeated noise block in one text, not just the first", () => {
  const text = "keep1 <system-reminder>one</system-reminder> middle <system-reminder>two\nlines</system-reminder><system-reminder>three</system-reminder> keep2";
  const stripped = stripNoiseXml(text, CONFIG.noisePatterns);
  assert.equal(stripped, "keep1  middle  keep2");
  // Production config (resolveConfig) deep-freezes patterns; global replace must
  // not write lastIndex on a frozen RegExp or leak lastIndex across calls.
  const frozen = Object.freeze(compileNoisePatterns(["<system-reminder>.*?</system-reminder>"]));
  assert.equal(stripNoiseXml(text, frozen), stripNoiseXml(text, frozen));
});

test("compileNoisePatterns rejects invalid regexes with the index", () => {
  assert.throws(() => compileNoisePatterns(["("]), /noisePatterns\[0\].*not a valid regular expression/);
});

test("pickToolKeyArg prefers the tool-specific field then any string", () => {
  assert.equal(pickToolKeyArg("read", { file_path: "a.js", offset: 1 }, {}), "a.js");
  assert.equal(pickToolKeyArg("unknown", { pattern: "*.ts" }, {}), "*.ts");
  assert.equal(pickToolKeyArg("bash", { command: "ls" }, {}), "ls");
  assert.equal(pickToolKeyArg("empty", { n: 5 }, {}), undefined);
  assert.equal(pickToolKeyArg("empty", null, {}), undefined);
  assert.equal(pickToolKeyArg("read", { file_path: "x" }, { read: "other" }), "x");
});

test("estimateDeepSeekTokens applies the docs weights: 0.3 non-CJK, 0.6 CJK", () => {
  assert.equal(estimateDeepSeekTokens("abc"), 0.9);
  assert.equal(estimateDeepSeekTokens("你好"), 1.2);
  assert.equal(estimateDeepSeekTokens("hi 你好!"), 2.4);
  assert.equal(estimateDeepSeekTokens(""), 0);
  assert.equal(isCjkChar("中"), true);
  assert.equal(isCjkChar("a"), false);
  assert.equal(isCjkChar("、"), true); // CJK punctuation
  assert.equal(isCjkChar("Ａ"), true); // fullwidth form
});

test("oneLineArg collapses multiline arguments to the first line plus a cap marker", () => {
  assert.equal(oneLineArg("ls -la"), "ls -la");
  assert.equal(oneLineArg("grep -n foo bar/baz\n\ncat x\necho y"), "grep -n foo bar/baz [+ 3 lines]");
  assert.equal(oneLineArg("a\r\nb"), "a [+ 1 lines]");
  assert.equal(oneLineArg("\ncommand"), "command [+ 1 lines]");
});

test("parseToolArguments tolerates invalid JSON", () => {
  assert.deepEqual(parseToolArguments('{"a":1}'), { a: 1 });
  assert.equal(parseToolArguments("{oops"), null);
});

test("projectToolResultText joins text and labels media", () => {
  assert.equal(projectToolResultText([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }]), "a\n[image]\nb");
});

test("excerptToolResult passes small results through and anchors the tail", () => {
  const small = "short result";
  assert.equal(excerptToolResult(small, 100, "seq 2"), small);
  const long = "HEAD_".repeat(500) + "TAIL_MARKER";
  const out = excerptToolResult(long, 100, "seq 2");
  assert.match(out, /^HEAD_/);
  assert.match(out, /TAIL_MARKER$/);
  assert.match(out, /\.\.\.\(elided from seq 2\)/);
});

test("isCheckpointSource recognizes the seam marker", () => {
  // Host 0.2.x shape (what `compactCheckpointSource()` actually emits).
  assert.equal(isCheckpointSource({ kind: "compact-checkpoint", compactionId: "c1" }), true);
  assert.equal(
    isCheckpointSource({ kind: "compact-checkpoint", compactionId: "c1", sourceCommandId: "cmd-1" }),
    true,
  );
  // Legacy host shape, kept so older checkpoints stay recallable.
  assert.equal(isCheckpointSource({ kind: "plugin", plugin: "compact" }), true);
  // Not checkpoints.
  assert.equal(isCheckpointSource({ kind: "plugin", plugin: "other" }), false);
  assert.equal(isCheckpointSource({ kind: "user" }), false);
  assert.equal(isCheckpointSource({ kind: "compact-checkpoint-typo" }), false);
  assert.equal(isCheckpointSource({}), false);
  assert.equal(isCheckpointSource(undefined), false);
  assert.equal(isCheckpointSource(null), false);
});

test("compileNodes collapses a tool step and elides reasoning", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "fix the bug" }], source: { kind: "user" } } },
    { seq: 2, message: { role: "assistant", content: [
      { type: "reasoning", text: "think think" },
      { type: "text", text: "on it" },
      { type: "tool-call", id: "c1", name: "read", arguments: '{"file_path":"a.js"}' }
    ] } },
    { seq: 3, message: { role: "user", content: [{ type: "tool-result", toolCallId: "c1", content: [{ type: "text", text: "file contents" }] }] } }
  ];
  const { entries, stats } = compileNodes(nodes, CONFIG);
  assert.equal(stats.toolCalls, 1);
  assert.equal(stats.toolResults, 1);
  assert.equal(stats.reasoningElided, 1);
  const text = entries.map((entry) => entry.text).join("\n");
  assert.match(text, /\[user\]\nfix the bug/);
  assert.match(text, /\[assistant\]\non it/);
  // One line per tool call, with the result pointer; the result itself is gone.
  assert.match(text, /\* read "a\.js" \(seq 2 -> result 3\)/);
  assert.doesNotMatch(text, /-> read: ok/);
  assert.doesNotMatch(text, /file contents/);
});

test("compileNodes renders multiline bash arguments as first line plus line count", () => {
  const nodes = [
    { seq: 1, message: { role: "assistant", content: [
      { type: "tool-call", id: "c1", name: "bash", arguments: '{"command":"grep -n foo src/index.js\\n\\ncat README.md\\necho done"}' }
    ], source: { provider: "p", model: "m" } } },
    { seq: 2, message: { role: "user", content: [{ type: "tool-result", toolCallId: "c1", content: [{ type: "text", text: "ok" }] }] } }
  ];
  const { entries } = compileNodes(nodes, CONFIG);
  const text = entries.map((entry) => entry.text).join("\n");
  assert.match(text, /\* bash "grep -n foo src\/index\.js \[\+\s*3 lines\]" \(seq 1 -> result 2\)/);
  assert.doesNotMatch(text, /cat README\.md/);
  assert.doesNotMatch(text, /echo done/);
});

test("compileNodes renders name-only rows for non-whitelisted tools", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "cleanup" }], source: { kind: "user" } } },
    { seq: 2, message: { role: "assistant", content: [
      { type: "tool-call", id: "j1", name: "job_kill", arguments: '{"job_id":"job-9","reason":"done"}' }
    ], source: { provider: "p", model: "m" } } },
    { seq: 3, message: { role: "user", content: [{ type: "tool-result", toolCallId: "j1", content: [{ type: "text", text: "killed" }] }] } }
  ];
  const { entries, stats } = compileNodes(nodes, CONFIG);
  assert.equal(stats.toolCalls, 1);
  const text = entries.map((entry) => entry.text).join("\n");
  assert.match(text, /\* job_kill \(seq 2 -> result 3\)/);
  assert.doesNotMatch(text, /job-9/);
  assert.doesNotMatch(text, /killed/);
});

test("compileNodes drops hideTools rows entirely", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "cleanup" }], source: { kind: "user" } } },
    { seq: 2, message: { role: "assistant", content: [
      { type: "tool-call", id: "j1", name: "job_kill", arguments: '{"job_id":"job-9"}' }
    ], source: { provider: "p", model: "m" } } }
  ];
  const { entries, stats } = compileNodes(nodes, { ...CONFIG, hideTools: ["job_kill"] });
  assert.equal(stats.toolCalls, 1);
  assert.equal(entries.length, 1);
  assert.doesNotMatch(entries[0].text, /job_kill/);
});

test("compileNodes treats an empty whitelist as unset and renders args", () => {
  // The cordis config pipeline injects `[]` for absent array keys; an empty
  // whitelist must fall back to the defaults, not render every tool name-only.
  const nodes = [
    { seq: 1, message: { role: "assistant", content: [
      { type: "tool-call", id: "c1", name: "read", arguments: '{"file_path":"a.js"}' }
    ], source: { provider: "p", model: "m" } } }
  ];
  const { entries } = compileNodes(nodes, { ...CONFIG, toolArgTools: [] });
  assert.match(entries[0].text, /\* read "a\.js"/);
});

test("compileNodes emits per-tool diagnostics when debug is on", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "go" }], source: { kind: "user" } } },
    { seq: 2, message: { role: "assistant", content: [
      { type: "tool-call", id: "c1", name: "read", arguments: '{"file_path":"a.js"}' }
    ], source: { provider: "p", model: "m" } } }
  ];
  const lines = [];
  const { entries } = compileNodes(nodes, { ...CONFIG, debug: true, debugSink: (line) => lines.push(line) });
  assert.ok(lines.some((line) => line.includes("rev=") && line.includes("nodes=2")), "compile banner logged");
  assert.ok(lines.some((line) => line.includes("name=read") && line.includes("whitelist=yes") && line.includes("argsType=string") && line.includes("arg=")), "tool diagnostics logged");
  assert.match(entries.map((entry) => entry.text).join("\n"), /\* read "a\.js"/);
  const off = [];
  compileNodes(nodes, { ...CONFIG, debug: false, debugSink: (line) => off.push(line) });
  assert.equal(off.length, 0, "no diagnostics when debug is off");
});

test("compileNodes strips noise and marks noise-only user messages", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "<system-reminder>only noise</system-reminder>" }], source: { kind: "user" } } },
    { seq: 2, message: { role: "user", content: [{ type: "text", text: "real question" }], source: { kind: "user" } } }
  ];
  const { entries, stats } = compileNodes(nodes, CONFIG);
  assert.equal(stats.noiseElided, 1);
  assert.match(entries[0].text, /user message elided: noise-only/);
  assert.match(entries[1].text, /real question/);
});

test("compileNodes copies prior checkpoints verbatim", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: "prior checkpoint body" }], source: { kind: "plugin", plugin: "compact", compactionId: "x" } } },
    { seq: 2, message: { role: "user", content: [{ type: "text", text: "new work" }], source: { kind: "user" } } }
  ];
  const { entries, stats } = compileNodes(nodes, CONFIG);
  assert.equal(stats.checkpoints, 1);
  // The durable node is a user/message, but the checkpoint is harness-generated
  // framing — it displays as [system], not [user].
  assert.match(entries[0].text, /^\[system\]\nprior checkpoint body/);
  assert.match(entries[1].text, /^\[user\]\nnew work/);
});

test("compileNodes labels images and documents", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "image", attachment: { id: "i1" } }], source: { kind: "user" } } },
    { seq: 2, message: { role: "assistant", content: [{ type: "document", attachment: { id: "d1" } }] } }
  ];
  const { stats } = compileNodes(nodes, CONFIG);
  assert.equal(stats.images, 1);
  assert.equal(stats.documents, 1);
});

test("compileNodes keeps reasoning when configured", () => {
  const nodes = [{ seq: 1, message: { role: "assistant", content: [{ type: "reasoning", text: "chain of thought" }] } }];
  const { stats } = compileNodes(nodes, { ...CONFIG, includeReasoning: true });
  assert.equal(stats.reasoningElided, 0);
});

test("compileRegion rescales budgets and front-elides under the cap", () => {
  const nodes = [];
  for (let seq = 1; seq <= 20; seq += 1) {
    nodes.push({ seq, message: { role: "user", content: [{ type: "text", text: `payload ${seq} ${"word ".repeat(80)}` }], source: { kind: "user" } } });
  }
  const { entries, stats, capped } = compileRegion(nodes, { ...CONFIG, maxTokens: 2000 });
  assert.ok(stats.tokens <= 2000 + 64, `tokens ${stats.tokens} within cap`);
  assert.ok(capped, "cap enforcement ran");
  assert.match(entries[0].text, /earlier entries elided/);
  // The newest node always survives.
  const last = entries[entries.length - 1];
  assert.match(last.text, /payload 20/);
});

test("compileRegion elides tool rows before conversation text", () => {
  const nodes = [];
  for (let seq = 1; seq <= 8; seq += 1) {
    nodes.push({ seq: seq * 2 - 1, message: { role: "user", content: [{ type: "text", text: `question ${seq}` }], source: { kind: "user" } } });
    nodes.push({
      seq: seq * 2,
      message: {
        role: "assistant",
        content: [
          { type: "text", text: `answer ${seq} ${"word ".repeat(200)}` },
          { type: "tool-call", id: `c${seq}`, name: "read", arguments: '{"file_path":"a.js"}' }
        ],
        source: { provider: "p", model: "m" }
      }
    });
    nodes.push({
      seq: seq * 2 + 1,
      message: { role: "user", content: [{ type: "tool-result", toolCallId: `c${seq}`, content: [{ type: "text", text: `${"data ".repeat(200)} end ${seq}` }] }] }
    });
  }
  // The cap binds below the rescale-converged total but above the total once
  // enough tool rows are removed, so only low-value rows may be elided — the
  // conversation text is rescaled but never removed.
  const { entries, stats, capped } = compileRegion(nodes, { ...CONFIG, maxTokens: 565 });
  assert.ok(capped, "cap enforcement ran");
  assert.ok(stats.elidedToolRows > 0, "low-value rows were elided first");
  assert.equal(stats.elidedRows, 0, "no conversation text was elided");
  const text = entries.map((entry) => entry.text).join("\n");
  assert.match(text, /tool\/result entries elided/);
  // Every conversation text survives elision.
  for (let seq = 1; seq <= 8; seq += 1) {
    assert.match(text, new RegExp(`question ${seq}`), `user text ${seq} survives`);
    assert.match(text, new RegExp(`answer ${seq}`), `assistant text ${seq} survives`);
  }
});

test("compileRegion keeps a text floor when budgets collapse", () => {
  const nodes = [];
  for (let seq = 1; seq <= 6; seq += 1) {
    nodes.push({ seq, message: { role: "user", content: [{ type: "text", text: `payload ${seq} ${"word ".repeat(200)}` }], source: { kind: "user" } } });
  }
  // A tiny cap forces heavy rescaling; text entries must keep their 32-token
  // floor (~128 chars) instead of collapsing to 8-token slivers.
  const { entries, capped } = compileRegion(nodes, { ...CONFIG, maxTokens: 150 });
  assert.ok(capped, "cap enforcement ran");
  const textEntries = entries.filter((entry) => /payload/.test(entry.text));
  assert.ok(textEntries.length > 0, "text entries survive");
  for (const entry of textEntries) {
    assert.ok(entry.text.length >= 96, `text entry keeps the floor (${entry.text.length} chars)`);
  }
});

test("frameCheckpoint wraps entries with the durable tags and the recall guide", () => {
  const blocks = frameCheckpoint(["a", "b"], "## header");
  assert.equal(blocks.length, 3);
  assert.match(blocks[0].text, /<compacted-checkpoint>$/);
  assert.equal(blocks[2].text, "</compacted-checkpoint>");
  // The recall guide heads the block, before the header line and entries.
  assert.match(blocks[1].text, /^RECALL: /);
  assert.match(blocks[1].text, /recall/);
  assert.match(blocks[1].text, /search/);
  assert.match(blocks[1].text, /## header\n\na\n\nb$/);
});

test("compileRegion leaves a [checkpoint N] line when a prior checkpoint is elided", () => {
  const nodes = [
    { seq: 1, message: { role: "user", content: [{ type: "text", text: `prior checkpoint ${"word ".repeat(2000)}` }], source: { kind: "plugin", plugin: "compact", compactionId: "x" } } },
    { seq: 2, message: { role: "user", content: [{ type: "text", text: "new question" }], source: { kind: "user" } } },
    { seq: 3, message: { role: "assistant", content: [{ type: "text", text: `new answer ${"word ".repeat(60)}` }], source: { provider: "p", model: "m" } } }
  ];
  const withOrdinals = compileRegion(nodes, { ...CONFIG, maxTokens: 60, checkpointOrdinals: new Map([[1, 1]]) });
  assert.ok(withOrdinals.capped, "cap enforcement ran");
  assert.ok(withOrdinals.stats.elidedRows >= 1, "oldest entries were elided");
  assert.match(withOrdinals.entries[0].text, /\[checkpoint 1\]/);
  assert.match(withOrdinals.entries[0].text, /earlier entries elided/);
  // Without the session-wide ordinal map the seq pointer is used instead.
  const without = compileRegion(nodes, { ...CONFIG, maxTokens: 60 });
  assert.match(without.entries[0].text, /\[checkpoint @ seq 1\]/);
  // The dropped checkpoint is never silently gone: the marker names it.
  assert.doesNotMatch(withOrdinals.entries[0].text, /prior checkpoint word/);
});

test("compileRegion exposes the newest entry head+tail from its filtered source under the cap", () => {
  // Upstream issue #1 shape: five tool pairs followed by a closing message,
  // under a cap that still binds after both elision passes. The elision
  // markers make the old `entries.length === 1` last-resort guard unreachable,
  // so the over-cap checkpoint shipped with the newest tail silently
  // head-truncated. The newest entry must instead keep both ends from its
  // filtered projection behind an explicit marker naming its seq, while
  // `stats.tokens` stays within `maxTokens`.
  const nodes = [];
  let seq = 1;
  for (let step = 1; step <= 5; step += 1) {
    nodes.push({ seq: seq++, message: { role: "user", content: [{ type: "text", text: `question ${step} ${"word ".repeat(60)}` }], source: { kind: "user" } } });
    nodes.push({ seq: seq++, message: { role: "assistant", content: [
      { type: "tool-call", id: `c${step}`, name: "read", arguments: `{"file_path":"f${step}.js"}` }
    ], source: { provider: "p", model: "m" } } });
    nodes.push({ seq: seq++, message: { role: "tool", content: [{ type: "text", text: `result body ${step} ${"data ".repeat(120)}` }] } });
  }
  const closingSeq = seq;
  nodes.push({ seq: seq++, message: { role: "user", content: [
    { type: "text", text: `HEADMARK ${"please confirm the final answer ".repeat(80)} TAILMARK` }
  ], source: { kind: "user" } } });
  const { entries, stats, capped } = compileRegion(nodes, { ...CONFIG, maxTokens: 64 });
  assert.equal(capped, true);
  assert.ok(stats.tokens <= 64, `tokens ${stats.tokens} within cap ${64}`);
  // Elision-summary markers survive Phase B (they drop last).
  const text = entries.map((entry) => entry.text).join("\n");
  assert.match(text, /tool\/result entries elided/);
  assert.match(text, /earlier entries elided/);
  // The newest entry keeps both ends behind an explicit marker naming its seq.
  const last = entries[entries.length - 1];
  assert.equal(last.seq, closingSeq);
  assert.match(last.text, /HEADMARK/);
  assert.match(last.text, /TAILMARK/);
  assert.match(last.text, new RegExp(`\\[seq ${closingSeq}: middle elided`));
});

test("compileRegion keeps the closing question intact on the issue #1 cap-40 fixture", () => {
  const nodes = [];
  for (let step = 0; step < 5; step += 1) {
    nodes.push({ seq: 1 + step * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `c${step}`, name: "read", arguments: JSON.stringify({ file_path: `f${step}.js` }) }] } });
    nodes.push({ seq: 2 + step * 2, message: { role: "tool", toolCallId: `c${step}`, content: [{ type: "text", text: `output of f${step} `.repeat(20) }] } });
  }
  nodes.push({ seq: 11, message: { role: "user", content: [{ type: "text", text: `status report ${"background ".repeat(300)}Should I record this in the notes?` }], source: { kind: "user" } } });
  const config = {
    textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16,
    maxTokens: 40, includeReasoning: false, stripNoiseXml: false, noisePatterns: [], hideTools: []
  };
  const { entries, stats, capped } = compileRegion(nodes, config);
  assert.equal(capped, true);
  assert.ok(stats.tokens <= config.maxTokens, `tokens ${stats.tokens} <= ${config.maxTokens}`);
  const last = entries[entries.length - 1];
  assert.equal(last.seq, 11);
  assert.match(last.text, /Should I record this in the notes\?/);
  assert.match(last.text, /\[seq 11: middle elided — recall\]/);
});

test("last-resort excerpt respects includeReasoning: false", () => {
  const nodes = [{
    seq: 1,
    message: {
      role: "assistant",
      content: [
        { type: "reasoning", text: `REASONINGLEAK ${"hidden thought ".repeat(200)}` },
        { type: "text", text: `ANSWERBODY ${"answer words ".repeat(200)} ANSWERMARK` }
      ],
      source: { provider: "p", model: "m" }
    }
  }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 24, includeReasoning: false });
  const text = entries.map((entry) => entry.text).join("\n");
  assert.ok(stats.tokens <= 24, `tokens ${stats.tokens} <= 24`);
  assert.doesNotMatch(text, /REASONINGLEAK/);
  assert.match(text, /ANSWERMARK/);
});

test("last-resort excerpt respects hideTools", () => {
  const nodes = [{
    seq: 1,
    message: {
      role: "assistant",
      content: [
        { type: "tool-call", id: "c1", name: "job_kill", arguments: '{"job_id":"HIDDENARGVALUE"}' },
        { type: "text", text: `ANSWERBODY ${"answer words ".repeat(200)} ANSWERMARK` }
      ],
      source: { provider: "p", model: "m" }
    }
  }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 24, hideTools: ["job_kill"] });
  const text = entries.map((entry) => entry.text).join("\n");
  assert.ok(stats.tokens <= 24, `tokens ${stats.tokens} <= 24`);
  assert.doesNotMatch(text, /HIDDENARGVALUE/);
  assert.doesNotMatch(text, /job_kill/);
  assert.match(text, /ANSWERMARK/);
});

test("last-resort excerpt respects stripNoiseXml", () => {
  const nodes = [{
    seq: 1,
    message: {
      role: "user",
      content: [{
        type: "text",
        text: `<system-reminder>NOISELEAK ${"noise body ".repeat(200)}</system-reminder> REALBODY ${"prose ".repeat(200)} TAILMARK`
      }],
      source: { kind: "user" }
    }
  }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 24, stripNoiseXml: true });
  const text = entries.map((entry) => entry.text).join("\n");
  assert.ok(stats.tokens <= 24, `tokens ${stats.tokens} <= 24`);
  assert.doesNotMatch(text, /NOISELEAK/);
  assert.doesNotMatch(text, /noise body/);
  assert.match(text, /TAILMARK/);
});

test("last-resort excerpt never resurrects an elided source block", () => {
  const nodes = [{
    seq: 1,
    message: {
      role: "user",
      content: [{ type: "text", text: `SOURCELEAK ${"injected instructions ".repeat(300)}` }],
      source: { kind: "agent-instructions" }
    }
  }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 16, elideSourceKinds: ["agent-instructions"] });
  const text = entries.map((entry) => entry.text).join("\n");
  assert.ok(stats.tokens <= 16, `tokens ${stats.tokens} <= 16`);
  assert.doesNotMatch(text, /SOURCELEAK/);
  assert.match(text, /seq 1/);
});

test("last-resort excerpt never resurrects collapsed checkpoint-injected bodies", () => {
  const snapshot = [
    "[MNEMON] Search Documents for substantial project records.",
    "",
    "MNEMON RUNTIME MEMORY SNAPSHOT",
    "",
    "USER.md (user profile)",
    '<runtime-memory-file name="USER.md">',
    `SNAPSHOTLEAK ${"memory body ".repeat(200)}`,
    "</runtime-memory-file>"
  ].join("\n");
  const nodes = [{
    seq: 1,
    message: {
      role: "user",
      content: [{ type: "text", text: `prior checkpoint prose\n\n${snapshot}\n\ncheckpoint TAILMARK` }],
      source: { kind: "compact-checkpoint", compactionId: "x" }
    }
  }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 24, elideCheckpointInjectedBodies: true });
  const text = entries.map((entry) => entry.text).join("\n");
  assert.ok(stats.tokens <= 24, `tokens ${stats.tokens} <= 24`);
  assert.doesNotMatch(text, /SNAPSHOTLEAK/);
  assert.doesNotMatch(text, /runtime-memory-file/);
});

/** Build the five-tool-pair + closing-message fixture used by the cap tests. */
function capFixture(closingText) {
  const nodes = [];
  let seq = 1;
  for (let step = 1; step <= 5; step += 1) {
    nodes.push({ seq: seq++, message: { role: "user", content: [{ type: "text", text: `question ${step} ${"word ".repeat(60)}` }], source: { kind: "user" } } });
    nodes.push({ seq: seq++, message: { role: "assistant", content: [{ type: "tool-call", id: `c${step}`, name: "read", arguments: `{"file_path":"f${step}.js"}` }], source: { provider: "p", model: "m" } } });
    nodes.push({ seq: seq++, message: { role: "tool", content: [{ type: "text", text: `result body ${step} ${"data ".repeat(120)}` }] } });
  }
  nodes.push({ seq: seq++, message: { role: "user", content: [{ type: "text", text: closingText }], source: { kind: "user" } } });
  return nodes;
}

test("newest prose keeps its head and closing tail at every cap above the marker floor", () => {
  // Regression for the caps that never tripped the over-cap branch: between
  // the floor and the point where the per-block rescale already fits, the
  // newest entry was cut head-only by `truncateTokens` while `stats.tokens`
  // stayed within `maxTokens`. Cap 64 kept the question only because that
  // level happened to overshoot first; 80, 96 and 128 stayed inside the cap
  // and lost it. The tail must survive at every such cap, not just the ones
  // that overshoot.
  const nodes = capFixture(`CLOSING_QUESTION_HEAD ${"please confirm the final answer ".repeat(80)} CLOSING_QUESTION_TAIL`);
  const budget = { ...CONFIG, maxTokens: 64, textTokens: 512, userTextTokens: 1024, toolCallTokens: 128, toolResultExcerptTokens: 256 };
  let checked = 0;
  for (let maxTokens = 56; maxTokens <= 128; maxTokens += 1) {
    const { entries, stats } = compileRegion(nodes, { ...budget, maxTokens });
    assert.ok(stats.tokens <= maxTokens, `maxTokens=${maxTokens}: tokens ${stats.tokens} over cap`);
    const last = entries[entries.length - 1];
    assert.equal(last.seq, 16, `maxTokens=${maxTokens}: newest entry stays last`);
    assert.match(last.text, /CLOSING_QUESTION_TAIL/, `maxTokens=${maxTokens}: closing tail survives`);
    assert.match(last.text, /\[seq 16: middle elided — recall\]/, `maxTokens=${maxTokens}: shared marker names the source`);
    checked += 1;
  }
  assert.ok(checked > 0);
  // The exact cap that used to lose the tail under the cap.
  for (const maxTokens of [80, 96, 128]) {
    const { entries } = compileRegion(nodes, { ...budget, maxTokens });
    const last = entries[entries.length - 1];
    assert.match(last.text, /CLOSING_QUESTION_TAIL/, `cap ${maxTokens} keeps the closing question`);
    assert.match(last.text, /^\[user\]\n/, "role header is preserved");
  }
});

test("issue #1 fixture keeps the closing question at every cap above its marker floor", () => {
  // The reporter's exact message shape and budgets, swept across the whole
  // 8..400 range. Below the marker floor the result may hold only the marker;
  // the only loss of the closing question allowed there is when the fixed
  // header + marker cannot fit the cap at all.
  const nodes = [];
  for (let i = 0; i < 5; i += 1) {
    nodes.push({ seq: 1 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `c${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
    nodes.push({ seq: 2 + i * 2, message: { role: "tool", toolCallId: `c${i}`, content: [{ type: "text", text: `output of f${i} `.repeat(20) }] } });
  }
  nodes.push({ seq: 11, message: { role: "user", content: [{ type: "text", text: `status report ${"background ".repeat(300)}Should I record this in the notes?` }] } });
  const config = {
    textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16,
    includeReasoning: false, stripNoiseXml: false, noisePatterns: [], hideTools: []
  };
  const question = "Should I record this in the notes?";
  for (let maxTokens = 38; maxTokens <= 400; maxTokens += 1) {
    const { entries, stats } = compileRegion(nodes, { ...config, maxTokens });
    assert.ok(stats.tokens <= maxTokens, `maxTokens=${maxTokens}: tokens ${stats.tokens} over cap`);
    const last = entries[entries.length - 1];
    assert.match(last.text, new RegExp(question.replace("?", "\\?")), `maxTokens=${maxTokens}: closing question survives`);
    assert.match(last.text, /\[seq 11: middle elided — recall\]/, `maxTokens=${maxTokens}: marker present`);
  }
});

test("a cap below the fixed marker floor is the only place the question can drop out", () => {
  // Explicitly documents the floor: header + `[seq 11: middle elided — recall]`
  // alone cost more than tiny caps can hold. At the first cap where the marker
  // itself fits, the closing tail must already be back.
  const nodes = [];
  for (let i = 0; i < 5; i += 1) {
    nodes.push({ seq: 1 + i * 2, message: { role: "assistant", content: [{ type: "tool-call", id: `c${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] } });
    nodes.push({ seq: 2 + i * 2, message: { role: "tool", toolCallId: `c${i}`, content: [{ type: "text", text: `output of f${i} `.repeat(20) }] } });
  }
  nodes.push({ seq: 11, message: { role: "user", content: [{ type: "text", text: `status report ${"background ".repeat(300)}Should I record this in the notes?` }] } });
  const config = { textTokens: 200, userTextTokens: 200, toolCallTokens: 8, toolResultExcerptTokens: 16, includeReasoning: false, stripNoiseXml: false, noisePatterns: [], hideTools: [] };
  const at38 = compileRegion(nodes, { ...config, maxTokens: 38 });
  assert.match(at38.entries[at38.entries.length - 1].text, /Should I record this in the notes\?/);
  const at30 = compileRegion(nodes, { ...config, maxTokens: 30 });
  assert.ok(at30.entries[at30.entries.length - 1].text.endsWith("notes?"), "below the normal budgets, the tail still keeps the words that fit");
  const at24 = compileRegion(nodes, { ...config, maxTokens: 24 });
  assert.equal(at24.entries[at24.entries.length - 1].text, "[user]\n[seq 11: middle elided — recall]", "at 24 tokens only the fixed header and marker fit");
});

test("the tail guard must not enlarge a truncated entry past the budget it already had", () => {
  // One node, a single per-block budget, and a total cap that fits after
  // rescaling: the rewritten entry must not grow tokens relative to the
  // head-only cut it replaces.
  const nodes = [{ seq: 1, message: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: `HEAD ${"visible prose ".repeat(120)} TAIL_MARKER?` }] } }];
  const { entries, stats } = compileRegion(nodes, { ...CONFIG, maxTokens: 64 });
  const last = entries[entries.length - 1];
  assert.ok(stats.tokens <= 64, `tokens ${stats.tokens} <= 64`);
  assert.match(last.text, /TAIL_MARKER\?/, "closing question kept");
});

test("tail guard keeps every configured filter applied", () => {
  // includeReasoning: false, hideTools, stripNoiseXml, elideSourceKinds and
  // elideCheckpointInjectedBodies all ran on the filtered projection; the
  // guard takes its ends from that same projection, never the raw source.
  {
    const nodes = [{ seq: 1, message: { role: "assistant", content: [
      { type: "reasoning", text: `HIDDEN_REASONING ${"secret thought ".repeat(80)}` },
      { type: "text", text: `VISIBLE_ANSWER ${"visible answer ".repeat(80)} TAIL_SENTINEL` }
    ] } }];
    const { entries } = compileRegion(nodes, { ...CONFIG, maxTokens: 64, includeReasoning: false });
    const text = entries.map((entry) => entry.text).join("\n");
    assert.doesNotMatch(text, /HIDDEN_REASONING/);
    assert.match(text, /TAIL_SENTINEL/);
  }
  {
    const nodes = [{ seq: 1, message: { role: "assistant", content: [
      { type: "text", text: `VISIBLE_TEXT ${"assistant prose ".repeat(80)} TAIL_SENTINEL` },
      { type: "tool-call", id: "c1", name: "secret_tool", arguments: '{"api_key":"SECRET_ARG_VALUE"}' }
    ] } }];
    const { entries } = compileRegion(nodes, { ...CONFIG, maxTokens: 64, hideTools: ["secret_tool"] });
    const text = entries.map((entry) => entry.text).join("\n");
    assert.doesNotMatch(text, /SECRET_ARG_VALUE/);
    assert.doesNotMatch(text, /secret_tool/);
    assert.match(text, /TAIL_SENTINEL/);
  }
  {
    const nodes = [{ seq: 1, message: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: `VISIBLE_PROSE ${"please answer ".repeat(80)}<system-reminder>SECRET_NOISE ${"noise payload ".repeat(120)}</system-reminder>` }] } }];
    const { entries } = compileRegion(nodes, { ...CONFIG, maxTokens: 64, stripNoiseXml: true });
    const text = entries.map((entry) => entry.text).join("\n");
    assert.doesNotMatch(text, /SECRET_NOISE/);
    assert.doesNotMatch(text, /noise payload/);
  }
  {
    const nodes = [{ seq: 1, message: { role: "user", source: { kind: "agent-instructions" }, content: [{ type: "text", text: `SECRET_INJECTED ${"injected body ".repeat(160)}` }] } }];
    const { entries } = compileRegion(nodes, { ...CONFIG, maxTokens: 64, elideSourceKinds: ["agent-instructions"] });
    const text = entries.map((entry) => entry.text).join("\n");
    assert.doesNotMatch(text, /SECRET_INJECTED/);
    assert.match(text, /seq 1/);
  }
});

test("head+tail cut never splits an emoji or other astral character", () => {
  // `tokenize` works on UTF-16 code units: an emoji is a high+low surrogate
  // pair. The fitter must treat the pair as one indivisible unit so a cut
  // never leaves a lone surrogate in the checkpoint.
  const loneSurrogates = (text) => {
    let count = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i += 1;
        else count += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        count += 1;
      }
    }
    return count;
  };
  const cases = [
    ["mid-emoji", `word 😀 ${" tailword".repeat(5)}`, 14],
    ["emoji tail", `${"HEADWORD "}${"word ".repeat(200)}${"😀".repeat(300)}`, 40],
    ["emoji only", "😀".repeat(400), 30],
    ["emoji at head", `😀 started text ${"word ".repeat(300)}`, 30],
    ["musical symbol", `${"HEADWORD "}${"note ".repeat(200)}${"𝄞".repeat(200)}`, 30],
    ["mixed scripts", `hello 😀😀😀 ${"中文也来了😀😀 ".repeat(100)} end𝄞`, 50]
  ];
  for (const [label, text, cap] of cases) {
    for (let maxTokens = 8; maxTokens <= cap + 60; maxTokens += 1) {
      const { entries, stats } = compileRegion([{ seq: 1, message: { role: "user", source: { kind: "user" }, content: [{ type: "text", text }] } }], { ...CONFIG, maxTokens });
      assert.ok(stats.tokens <= maxTokens || maxTokens <= 37, `${label}@${maxTokens}: tokens ${stats.tokens} exceed cap`);
      for (const entry of entries) {
        assert.equal(loneSurrogates(entry.text), 0, `${label}@${maxTokens}: lone surrogate in ${JSON.stringify(entry.text.slice(0, 160))}`);
      }
    }
  }
  // The exact minimal pair that used to come out as `\ud83d`.
  const { entries } = compileRegion([{ seq: 1, message: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: `word 😀${" tailword".repeat(5)}` }] } }], { ...CONFIG, maxTokens: 14 });
  assert.equal(loneSurrogates(entries[entries.length - 1].text), 0);
});

test("joinCompiledEntries keeps tool runs compact and separates groups", () => {
  const entries = [
    { seq: 1, text: "[user]\nquestion", kind: "text" },
    { seq: 2, text: "* read \"a.js\" (seq 2 -> result 3)", kind: "tool" },
    { seq: 2, text: "* write \"b.js\" (seq 2 -> result 4)", kind: "tool" },
    { seq: 5, text: "* bash (seq 5 -> result 6)", kind: "tool" },
    { seq: 7, text: "[assistant]\ndone", kind: "text" }
  ];
  assert.equal(
    joinCompiledEntries(entries),
    "[user]\nquestion\n\n* read \"a.js\" (seq 2 -> result 3)\n* write \"b.js\" (seq 2 -> result 4)\n* bash (seq 5 -> result 6)\n\n[assistant]\ndone"
  );
  // Strings behave like text entries.
  assert.equal(joinCompiledEntries(["guide", "header", "a", "b"]), "guide\n\nheader\n\na\n\nb");
  assert.equal(joinCompiledEntries([]), "");
});
