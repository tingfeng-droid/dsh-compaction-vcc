/**
 * Checkpoint recall-guide visibility tests: VCC must not instruct an agent to
 * use `recall`/`search` when its scoped tool set cannot see those tools (e.g.
 * `chat` preset root allowlist or subagent `toolFilter`), while keeping output
 * byte-identical when both tools are visible.
 * @module dsh-compaction-vcc/test/recall-guide-visibility
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { createAssistantMessage, createToolResultMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { makeSession } from "./helpers/session.js";
import { sessionEventAt } from "../src/session-compat.js";
import { InstantCompactionEngine } from "../src/index.js";
import { compactSurfaceRegion } from "../src/region.js";
import { RECALL_GUIDE, frameCheckpoint, stripPriorCheckpointFraming } from "../src/compiler.js";

function seedEvents() {
  const user = createUserMessage({
    content: [{ type: "text", text: "please fix the bug" }],
    source: { kind: "user" }
  });
  const assistant = createAssistantMessage({
    content: [
      { type: "text", text: "on it" },
      { type: "tool-call", id: "call-1", name: "read", arguments: '{"file_path":"a.js"}' }
    ],
    source: { provider: "p", model: "m" }
  });
  const result = createToolResultMessage({
    callId: "call-1",
    content: [{ type: "text", text: "file content" }],
    isError: false
  });
  const assistant2 = createAssistantMessage({
    content: [{ type: "text", text: "done" }],
    source: { provider: "p", model: "m" }
  });
  const user2 = createUserMessage({
    content: [{ type: "text", text: "thank you" }],
    source: { kind: "user" }
  });
  return [
    { type: "turn/start", seq: 0, time: 1, data: { turn: 1 } },
    { type: "user/message", seq: 1, time: 2, data: user, surfaceOp: "append" },
    { type: "assistant/message", seq: 2, time: 3, data: { turn: 1, step: 0, stream: [], message: assistant }, surfaceOp: "append" },
    { type: "tool/result", seq: 3, time: 4, data: { message: result }, surfaceOp: "append" },
    { type: "assistant/message", seq: 4, time: 5, data: { turn: 1, step: 0, stream: [], message: assistant2 }, surfaceOp: "append" },
    { type: "user/message", seq: 5, time: 6, data: user2, surfaceOp: "append" },
    { type: "turn/end", seq: 6, time: 7, data: { turn: 1 } }
  ];
}

function makeCtx({ toolsService, warnings }) {
  const ctx = new Context();
  ctx.provide("tokenMeter", {
    measure: (target) => ({
      logRevision: 0,
      baseline: { kind: "none", tokens: 0 },
      surfaceDeltaTokens: 0,
      totalTokens: 0,
      surfaceTokens: 0,
      nodes: target.surface.nodes.map((seq) => ({ seq, tokens: 100 }))
    }),
    estimateMessage: (message) => message.content.reduce((total, block) => total + Math.ceil((block.text?.length ?? 0) / 4), 0)
  });
  if (toolsService !== undefined) ctx.provide("tools", toolsService);
  ctx.provide("logger", {
    warn: (msg) => warnings.push(String(msg)),
    info: () => {},
    debug: () => {},
    error: () => {}
  });
  return ctx;
}

async function compactOnce(engine, session, agent) {
  return compactSurfaceRegion(engine.regionDependencies(), session, 1, 4, agent, {
    owner: null,
    stability: "selected-span"
  }, undefined);
}

function checkpointText(session, result) {
  const ev = sessionEventAt(session, result.summarySeq + 1);
  return ev.data.content.map((block) => block.text).join("\n");
}

test("frameCheckpoint guide option omits guide on null and round-trips cleanly across rounds", () => {
  const entries = ["entry one", "entry two"];
  const header = "## Compiled checkpoint: 4 nodes (seqs 1-4, ~400 tokens) — 2 entries, ~10 tokens compiled";
  const intro = "自动压缩: 将 4 个节点 / ~400 tokens 编译为 2 条目 / ~10 tokens";
  const footer = "尾部原文保留: 1 节点 / ~100 tokens（未被压缩,仍在对话中）";
  const withDefault = frameCheckpoint(entries, header, intro, footer);
  const withExplicitDefault = frameCheckpoint(entries, header, intro, footer, undefined);
  assert.deepEqual(withExplicitDefault, withDefault, "omitted/undefined guide keeps byte-identical default output");
  assert.ok(withDefault[1].text.startsWith(RECALL_GUIDE));

  const noGuide = frameCheckpoint(entries, header, intro, footer, null);
  assert.ok(!noGuide[1].text.includes(RECALL_GUIDE), "guide omitted when null passed");
  assert.ok(noGuide[1].text.includes("entry one"));

  // Prior checkpoint without guide: stripping then re-framing never nests or loses body.
  const stripped = stripPriorCheckpointFraming(noGuide);
  assert.deepEqual(stripped, [{ type: "text", text: entries.join("\n\n") }]);
  const strippedDefault = stripPriorCheckpointFraming(withDefault);
  assert.deepEqual(stripped, strippedDefault, "guide-absent and guide-present checkpoints strip to identical body");
});

test("recall guide omitted and operator warned once when recall/search are not visible to agent", async () => {
  const session = makeSession("session-hidden", seedEvents());
  const session2 = makeSession("session-hidden-2", seedEvents());
  const hiddenSessions = new Set([session, session2]);
  const agent = { session };
  const warnings = [];
  const toolsService = {
    get: (name, scope) => (scope && hiddenSessions.has(scope.session) ? undefined : { name })
  };
  const ctx = makeCtx({ toolsService, warnings });
  const engine = new InstantCompactionEngine(ctx, { auto: false });
  const result = await compactOnce(engine, session, agent);
  const text = checkpointText(session, result);
  assert.ok(!text.includes(RECALL_GUIDE), "checkpoint must not carry RECALL_GUIDE when tools hidden");
  assert.ok(!text.includes("RECALL: append-only log"), "no recall preamble claim of losslessness");
  assert.match(text, /\* read "a\.js" \(seq 2 -> result 3\)/, "compiled body entries still present");
  assert.equal(warnings.length, 1, `expected one visibility warning, got ${JSON.stringify(warnings)}`);
  assert.match(warnings[0], /recall/);
  assert.match(warnings[0], /search/);

  engine.recallToolsAvailable(agent);
  assert.equal(warnings.length, 1, "same agent warned only once");

  // A separate affected agent/session gets its own operator warning.
  await compactOnce(engine, session2, { session: session2 });
  assert.equal(warnings.length, 2);
});

test("only one of recall/search visible also omits guide and names the hidden tool", async () => {
  const session = makeSession("session-partial", seedEvents());
  const agent = { session };
  const warnings = [];
  const toolsService = {
    get: (name, scope) => (scope === agent && name === "recall" ? undefined : { name })
  };
  const ctx = makeCtx({ toolsService, warnings });
  const engine = new InstantCompactionEngine(ctx, { auto: false });
  const result = await compactOnce(engine, session, agent);
  const text = checkpointText(session, result);
  assert.ok(!text.includes(RECALL_GUIDE), "guide requires both recall and search to be visible");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /compaction-vcc: recall not visible/);
  assert.ok(!warnings[0].includes("recall and search"));
});

test("a throwing logger never flips recallToolsAvailable visibility result", () => {
  const session = makeSession("session-throw-logger", seedEvents());
  const agent = { session };
  const ctx = new Context();
  ctx.provide("tools", { get: () => undefined });
  ctx.provide("logger", {
    warn: () => {
      throw new Error("logger exploded");
    }
  });
  const engine = new InstantCompactionEngine(ctx, { auto: false });
  assert.equal(engine.recallToolsAvailable(agent), false, "logger failure must not re-enable guide");
});

test("visible tools (and absent tools service) keep checkpoint content byte-identical", async () => {
  const sessionPlain = makeSession("session-plain", seedEvents());
  const ctxPlain = makeCtx({ warnings: [] });
  const enginePlain = new InstantCompactionEngine(ctxPlain, { auto: false });
  const plainResult = await compactOnce(enginePlain, sessionPlain, undefined);

  const sessionVisible = makeSession("session-visible", seedEvents());
  const agentVisible = { session: sessionVisible };
  const warnings = [];
  const toolsService = { get: (name) => ({ name }) };
  const ctxVisible = makeCtx({ toolsService, warnings });
  const engineVisible = new InstantCompactionEngine(ctxVisible, { auto: false });
  const visibleResult = await compactOnce(engineVisible, sessionVisible, agentVisible);

  assert.deepEqual(
    sessionEventAt(sessionVisible, visibleResult.summarySeq + 1).data.content,
    sessionEventAt(sessionPlain, plainResult.summarySeq + 1).data.content,
    "checkpoint content must be byte-identical when tools are visible"
  );
  assert.ok(checkpointText(sessionVisible, visibleResult).includes(RECALL_GUIDE));
  assert.deepEqual(warnings, [], "no warnings when recall and search are visible");
});

test("cap-hit notice omits recall pointer when recall/search are hidden and strips on next round", async () => {
  const runCapped = async (hideTools) => {
    const longText = "chunk of output text ".repeat(600);
    const result = createToolResultMessage({
      callId: "call-1",
      content: [{ type: "text", text: longText }],
      isError: false
    });
    const evs = seedEvents();
    evs.find((e) => e.type === "tool/result").data.message = result;
    const session = makeSession(`session-cap-${hideTools}`, evs);
    const warnings = [];
    const toolsService = hideTools ? { get: () => undefined } : { get: (name) => ({ name }) };
    const ctx = makeCtx({ toolsService, warnings });
    const engine = new InstantCompactionEngine(ctx, { auto: false, checkpointCap: 150 });
    const dependencies = { ...engine.regionDependencies(), checkpointCap: 150 };
    const res = await compactSurfaceRegion(dependencies, session, 1, 4, { session }, {
      owner: null,
      stability: "selected-span"
    }, undefined);
    const content = sessionEventAt(session, res.summarySeq + 1).data.content;
    return { content, text: content.map((b) => b.text).join("\n") };
  };

  const hidden = await runCapped(true);
  assert.ok(hidden.text.includes("上下文已接近上限"), "cap notice still reports dropped entries");
  assert.match(hidden.text, /⚠️ \*\*上下文已接近上限[^\n]*建议尽快开新对话。/);
  assert.ok(!hidden.text.includes("`recall`"), "hidden-tool checkpoint must not mention recall in cap notice");
  assert.ok(!hidden.text.includes(RECALL_GUIDE));
  const hiddenStripped = stripPriorCheckpointFraming(hidden.content).map((b) => b.text).join("\n");
  assert.ok(!hiddenStripped.includes("上下文已接近上限"), "guide-less cap notice strips cleanly on next round");

  const visible = await runCapped(false);
  assert.ok(visible.text.includes("`recall`"), "visible-tool cap notice keeps recall recovery pointer (unchanged default)");
  assert.ok(!stripPriorCheckpointFraming(visible.content).map((b) => b.text).join("\n").includes("上下文已接近上限"));
});
