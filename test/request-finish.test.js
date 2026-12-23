/**
 * DSH 0.4 host-contract tests for automatic context-overflow recovery.
 *
 * Host 0.4 removed the former request-error event and dispatches
 * `agent/request-finish` after every attempt. A finish carries a reason:
 * `kind` is `error` or `aborted` for failed attempts (with `failure`), while
 * successful finishes such as `stop`, `tool-calls`, and `max-tokens` carry no
 * failure.
 *
 * These tests pin both halves of the migration:
 *   - wiring: auto mode listens on `agent/request-finish` only;
 *   - behavior: only an uncancelled error/aborted finish whose failure code is
 *     CONTEXT_WINDOW_EXCEEDED_CODE may compact; budgets, durable generation
 *     progress, failure handling, and every pass-through branch stay intact.
 *
 * The real-transaction cases use the repository's version-adaptive detached
 * session fixture (a live host session is never touched). Policy-matrix cases
 * use a minimal agent/session double so each branch is isolated.
 * @module dsh-compaction-vcc/test/request-finish
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import {
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createAssistantMessage,
  createUserMessage
} from "@deepseek-ai/dsh-llm";
import { InstantCompactionEngine } from "../src/index.js";
import { makeSession } from "./helpers/session.js";

/** Unique resolved value of the innermost `next()` in a waterfall dispatch. */
const INNER_RESULT = Object.freeze({ source: "innermost-next" });

/** Minimal successful compaction result consumed by the recovery logger. */
const FAKE_RESULT = Object.freeze({
  shadowedSeqs: [1, 2],
  shadowedRange: { start: 1, end: 2 },
  shadowedTokenCount: 123
});

/** Names registered only by the automatic-compaction wiring, not by Cordis. */
const AUTO_EVENT_NAMES = ["agent/pre-step", "agent/request-finish", "agent/status", "session/event"];

/**
 * Create a fresh Cordis context with the engine's token meter and a logger
 * whose records stay in memory.
 * @param {object} config raw engine configuration.
 * @param {object} [meter] token meter service; omitted when recovery never
 *   reaches compaction.
 */
function createHarness(config = {}, meter = undefined) {
  const ctx = new Context();
  const logs = { info: [], warn: [] };
  ctx.logger.info = (...args) => logs.info.push(args.map(String).join(" "));
  ctx.logger.warn = (...args) => logs.warn.push(args.map(String).join(" "));
  if (meter !== undefined) ctx.provide("tokenMeter", meter);
  const engine = new InstantCompactionEngine(ctx, config);
  return { ctx, engine, logs };
}

/** Business listeners currently registered on a context, sorted for stable comparison. */
function automaticListeners(ctx) {
  return Object.keys(ctx.events._hooks).filter((name) => !name.startsWith("internal/")).sort();
}

/**
 * Dispatch one request-finish through the same waterfall the host uses.
 * @returns the outermost listener's result and how often the innermost next ran.
 */
async function finish(ctx, payload) {
  let nextCalls = 0;
  const value = await ctx.waterfall("agent/request-finish", payload, () => {
    nextCalls += 1;
    return INNER_RESULT;
  });
  return { value, nextCalls };
}

/** Build the payload shape of a failed request finish. */
function overflowPayload(agent, signal, kind = "error") {
  return {
    agent,
    reason: { kind, failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE, message: "prompt exceeds the model context window" } },
    signal
  };
}

/**
 * Token meter that prices every surface node at 1000 tokens and text at 4
 * chars per token. The node price is deliberately larger than the framed
 * checkpoint estimate of the fixture below, so the engine's shrink guard (a
 * replacement must be smaller than the shadowed span) accepts the commit.
 */
const METER = {
  measure: (target) => ({
    nodes: target.surface.nodes.map((seq) => ({ seq, tokens: 1000 })),
    totalTokens: target.surface.nodes.length * 1000
  }),
  estimateMessage: (message) => message.content.reduce((total, block) => total + Math.ceil((block.text?.length ?? 0) / 4), 0)
};

/**
 * Detached live-shaped session with two complete turns and a second turn left
 * open, as required for an automatic in-turn compaction, plus a durable routed
 * request header (`p`/`m`).
 */
function makeOverflowSession(id) {
  return makeSession(id, [
    { type: "turn/start", seq: 0, time: 1, data: { turn: 1 } },
    { type: "request/header", seq: 1, time: 2, data: { header: { config: { provider: "p", model: "m" } }, reason: "initial" } },
    {
      type: "user/message", seq: 2, time: 3, surfaceOp: "append",
      data: createUserMessage({ content: [{ type: "text", text: "First turn: please investigate the failing build and report back." }], source: { kind: "user" } })
    },
    {
      type: "assistant/message", seq: 3, time: 4, surfaceOp: "append",
      data: { turn: 1, step: 0, stream: [], message: createAssistantMessage({ content: [{ type: "text", text: "I checked the build log; the failure is in the packaging step." }], source: { provider: "p", model: "m" } }) }
    },
    { type: "turn/start", seq: 4, time: 5, data: { turn: 2 } },
    {
      type: "user/message", seq: 5, time: 6, surfaceOp: "append",
      data: createUserMessage({ content: [{ type: "text", text: "Thanks. Keep the latest exchange verbatim." }], source: { kind: "user" } })
    },
    {
      type: "assistant/message", seq: 6, time: 7, surfaceOp: "append",
      data: { turn: 2, step: 0, stream: [], message: createAssistantMessage({ content: [{ type: "text", text: "Understood." }], source: { provider: "p", model: "m" } }) }
    }
  ]);
}

/** Assert the live surface was durably compacted and the tail remained verbatim. */
function assertRealOverflowRecovery(session, beforeNodes, beforeGeneration) {
  assert.ok(session.surface.replaceGeneration > beforeGeneration, "replaceGeneration must advance after a committed checkpoint");
  assert.notEqual(session.surface.nodes[0], beforeNodes[0], "the newest checkpoint node must replace the compacted head");
  assert.deepEqual(session.surface.nodes.slice(-2), beforeNodes.slice(-2), "the retained tail must stay in place");
  const events = session.snapshotEvents();
  const types = events.map((event) => event.type);
  assert.ok(types.includes("compaction/start"), "durable compaction/start must be appended");
  assert.ok(types.includes("compaction/end"), "durable compaction/end must be appended");
  const summary = events.find((event) => event.type === "compaction/summary");
  assert.ok(summary !== undefined, "durable compaction/summary must be appended");
  assert.equal(summary.data.provider, "dsh-compaction-vcc");
  assert.equal(summary.data.model, "vcc-compiler");
  const checkpoint = events.find((event) => event.type === "user/message" && event.data?.source?.kind === "compact-checkpoint");
  assert.ok(checkpoint !== undefined, "a compact-checkpoint replacement must be committed");
  assert.ok(checkpoint.seq > summary.seq);
}

/**
 * Minimal agent/session double whose only job is to expose a routed target and
 * a mutable surface generation counter.
 */
function stubAgent({ provider = "p", model = "m", header = true } = {}) {
  return {
    session: {
      surface: { replaceGeneration: 0 },
      requestHeader: () => header ? { config: { provider, model } } : undefined
    }
  };
}

/**
 * Swap the engine's compaction step for a recording stub.
 * @returns the recorded invocations in order.
 */
function recordCompaction(engine, behavior) {
  const calls = [];
  engine.compactIfNeeded = async (agent, trigger, signal) => {
    calls.push({ agent, trigger, signal });
    return behavior(agent, trigger, signal, calls.length);
  };
  return calls;
}

// ── wiring ─────────────────────────────────────────────────────────────────

test("auto: true registers request-finish and never the removed request-error event", () => {
  const { ctx, engine } = createHarness({ auto: true });
  assert.deepEqual(automaticListeners(ctx), [...AUTO_EVENT_NAMES].sort());
  assert.equal(Object.hasOwn(ctx.events._hooks, "agent/request-error"), false);
  for (const name of Object.keys(ctx.events._hooks)) assert.ok(!name.includes("request-error"), `unexpected listener ${name}`);
  assert.equal(ctx.events._hooks["agent/request-finish"].length, 1);
  engine._autoDisposer();
  assert.deepEqual(automaticListeners(ctx), []);
});

test("the auto flag gates the request-finish listener in both directions", () => {
  const { ctx, engine } = createHarness({ auto: false });
  assert.deepEqual(automaticListeners(ctx), []);
  assert.equal(engine._autoDisposer, null);
  engine.source = () => ({ ...engine.entry, auto: true });
  engine._reloadConfig();
  assert.deepEqual(automaticListeners(ctx), [...AUTO_EVENT_NAMES].sort());
  engine.source = () => ({ ...engine.entry, auto: false });
  engine._reloadConfig();
  assert.deepEqual(automaticListeners(ctx), []);
  assert.equal(engine._autoDisposer, null);
});

// ── real durable transactions ──────────────────────────────────────────────

test("error finish with the overflow code compacts the real session and returns retry once", async () => {
  const { ctx, engine, logs } = createHarness({}, METER);
  const session = makeOverflowSession("real-error");
  const agent = { session };
  const beforeNodes = [...session.surface.nodes];
  const beforeGeneration = session.surface.replaceGeneration;
  const first = await finish(ctx, overflowPayload(agent, new AbortController().signal, "error"));
  assert.deepEqual(first.value, { kind: "retry" });
  assert.equal(first.nextCalls, 0);
  assertRealOverflowRecovery(session, beforeNodes, beforeGeneration);
  assert.equal(engine.overflowRetries.get(agent), 1);
  assert.equal(logs.info.filter((line) => line.includes("context overflow recovery")).length, 1);
  // Second overflow through the same real listener is past the default budget
  // and must reach the original handler without another transaction.
  const afterFirstNodes = [...session.surface.nodes];
  const afterFirstGeneration = session.surface.replaceGeneration;
  const second = await finish(ctx, overflowPayload(agent, new AbortController().signal, "error"));
  assert.strictEqual(second.value, INNER_RESULT);
  assert.equal(second.nextCalls, 1);
  assert.deepEqual(session.surface.nodes, afterFirstNodes);
  assert.equal(session.surface.replaceGeneration, afterFirstGeneration);
  assert.equal(logs.info.filter((line) => line.includes("context overflow recovery")).length, 1);
});

test("aborted finish with the overflow code and a live signal also compacts and retries", async () => {
  const { ctx, engine, logs } = createHarness({}, METER);
  const session = makeOverflowSession("real-aborted");
  const agent = { session };
  const beforeNodes = [...session.surface.nodes];
  const beforeGeneration = session.surface.replaceGeneration;
  const signal = new AbortController().signal;
  assert.equal(signal.aborted, false);
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, signal, "aborted"));
  assert.deepEqual(value, { kind: "retry" });
  assert.equal(nextCalls, 0);
  assertRealOverflowRecovery(session, beforeNodes, beforeGeneration);
  assert.equal(engine.overflowRetries.get(agent), 1);
  assert.equal(logs.info.filter((line) => line.includes("context overflow recovery")).length, 1);
});

// ── pass-through matrix ────────────────────────────────────────────────────

const PASS_THROUGH_REASONS = [
  ["stop without failure", { kind: "stop" }],
  ["tool-calls without failure", { kind: "tool-calls" }],
  ["max-tokens without failure", { kind: "max-tokens" }],
  ["error without failure", { kind: "error" }],
  ["aborted without failure", { kind: "aborted" }],
  ["error with null failure", { kind: "error", failure: null }],
  ["aborted with another failure code", { kind: "aborted", failure: { code: "REQUEST_ABORTED_UPSTREAM" } }],
  ["error with another failure code", { kind: "error", failure: { code: "AUTHENTICATION_FAILED" } }],
  ["stop that claims the overflow code", { kind: "stop", failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } }],
  ["tool-calls that claims the overflow code", { kind: "tool-calls", failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } }],
  ["max-tokens that claims the overflow code", { kind: "max-tokens", failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } }],
  ["unknown kind without failure", { kind: "cancelled-by-user" }],
  ["missing kind", { failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } }],
  ["missing reason", undefined]
];

for (const [label, reason] of PASS_THROUGH_REASONS) {
  test(`passes through without compacting: ${label}`, async () => {
    const { ctx, engine, logs } = createHarness({});
    const agent = stubAgent();
    const calls = recordCompaction(engine, () => {
      throw new Error("compaction must not be invoked for a non-overflow finish");
    });
    const { value, nextCalls } = await finish(ctx, { agent, reason, signal: new AbortController().signal });
    assert.strictEqual(value, INNER_RESULT);
    assert.equal(nextCalls, 1);
    assert.equal(calls.length, 0);
    assert.equal(agent.session.surface.replaceGeneration, 0);
    assert.equal(engine.overflowRetries.get(agent), undefined);
    assert.deepEqual(logs.warn, []);
  });
}

test("passes through without compacting: overflow failure on an already cancelled signal", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  const controller = new AbortController();
  controller.abort();
  const calls = recordCompaction(engine, () => {
    throw new Error("compaction must not be invoked when the signal is already cancelled");
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, controller.signal, "error"));
  assert.strictEqual(value, INNER_RESULT);
  assert.equal(nextCalls, 1);
  assert.equal(calls.length, 0);
  assert.equal(agent.session.surface.replaceGeneration, 0);
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual(logs.warn, []);
});

test("passes through without compacting when no durable routed target exists", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent({ header: false });
  const calls = recordCompaction(engine, () => {
    throw new Error("compaction must not be invoked without a routed target");
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, new AbortController().signal, "error"));
  assert.strictEqual(value, INNER_RESULT);
  assert.equal(nextCalls, 1);
  assert.equal(calls.length, 0);
  assert.deepEqual(logs.warn, []);
});

// ── retry budget, progress, and failure branches ───────────────────────────

test("default maxOverflowRetries allows exactly one overflow retry per agent", async () => {
  const { ctx, engine } = createHarness({});
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const signal = new AbortController().signal;
  const payload = overflowPayload(agent, signal, "error");
  assert.equal(engine.config.maxOverflowRetries, 1);
  const first = await finish(ctx, payload);
  assert.deepEqual(first.value, { kind: "retry" });
  assert.equal(first.nextCalls, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, agent);
  assert.equal(calls[0].trigger, "context-overflow");
  assert.equal(calls[0].signal, signal);
  assert.equal(engine.overflowRetries.get(agent), 1);
  const afterFirstGeneration = agent.session.surface.replaceGeneration;
  const second = await finish(ctx, payload);
  assert.strictEqual(second.value, INNER_RESULT);
  assert.equal(second.nextCalls, 1);
  assert.equal(calls.length, 1, "the exhausted budget must not invoke compaction again");
  assert.equal(agent.session.surface.replaceGeneration, afterFirstGeneration);
  assert.equal(engine.overflowRetries.get(agent), 1);
});

test("a configured maxOverflowRetries budget permits exactly that many retries", async () => {
  const { ctx, engine } = createHarness({ maxOverflowRetries: 2 });
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.equal(calls.length, 2);
  assert.equal(engine.overflowRetries.get(agent), 2);
  const exhausted = await finish(ctx, payload);
  assert.strictEqual(exhausted.value, INNER_RESULT);
  assert.equal(exhausted.nextCalls, 1);
  assert.equal(calls.length, 2);
});

test("an exact-target maxOverflowRetries override applies only to that model", async () => {
  const { ctx, engine } = createHarness({
    maxOverflowRetries: 1,
    modelPolicies: [{ provider: "p", model: "m", maxOverflowRetries: 0 }]
  });
  const disabled = stubAgent({ provider: "p", model: "m" });
  const other = stubAgent({ provider: "p", model: "other" });
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const disabledResult = await finish(ctx, overflowPayload(disabled, new AbortController().signal, "error"));
  assert.strictEqual(disabledResult.value, INNER_RESULT);
  assert.equal(disabledResult.nextCalls, 1);
  assert.equal(calls.length, 0);
  assert.equal(disabled.session.surface.replaceGeneration, 0);
  const otherResult = await finish(ctx, overflowPayload(other, new AbortController().signal, "error"));
  assert.deepEqual(otherResult.value, { kind: "retry" });
  assert.equal(otherResult.nextCalls, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, other);
});

test("an assistant/message resets the overflow budget for that session's agent", async () => {
  const { ctx, engine } = createHarness({});
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.deepEqual((await finish(ctx, payload)).value, INNER_RESULT);
  assert.equal(calls.length, 1);
  assert.equal(engine.overflowRetries.get(agent), 1);
  ctx.emit("session/event", agent.session, { type: "assistant/message" });
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.equal(calls.length, 2);
  assert.equal(engine.overflowRetries.get(agent), 1);
});

test("an idle agent/status resets the overflow budget", async () => {
  const { ctx, engine } = createHarness({});
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.deepEqual((await finish(ctx, payload)).value, INNER_RESULT);
  assert.equal(calls.length, 1);
  ctx.emit("agent/status", { agent, status: "running" });
  assert.deepEqual((await finish(ctx, payload)).value, INNER_RESULT);
  assert.equal(calls.length, 1, "a non-idle status must not reset the budget");
  ctx.emit("agent/status", { agent, status: "idle" });
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual((await finish(ctx, payload)).value, { kind: "retry" });
  assert.equal(calls.length, 2);
});

test("a committed compaction that advances replaceGeneration returns retry and logs the result", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, new AbortController().signal, "error"));
  assert.deepEqual(value, { kind: "retry" });
  assert.equal(nextCalls, 0);
  assert.equal(calls.length, 1);
  assert.equal(agent.session.surface.replaceGeneration, 1);
  assert.equal(engine.overflowRetries.get(agent), 1);
  assert.deepEqual(logs.info, ["compaction (context overflow recovery): shadowed 2 surface nodes (seqs 1-2, ~123 tokens) with the instant compiler"]);
  assert.deepEqual(logs.warn, []);
});

test("durable progress still retries when compaction reports no result object, without logging a result", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    return null;
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, new AbortController().signal, "error"));
  assert.deepEqual(value, { kind: "retry" });
  assert.equal(nextCalls, 0);
  assert.equal(engine.overflowRetries.get(agent), 1);
  assert.deepEqual(logs.info, []);
  assert.deepEqual(logs.warn, []);
});

test("a compaction success that leaves replaceGeneration unchanged passes through and consumes no budget", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  let advance = false;
  const calls = recordCompaction(engine, (target) => {
    if (advance) target.session.surface.replaceGeneration += 1;
    return FAKE_RESULT;
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  const unchanged = await finish(ctx, payload);
  assert.strictEqual(unchanged.value, INNER_RESULT);
  assert.equal(unchanged.nextCalls, 1);
  assert.equal(calls.length, 1);
  assert.equal(agent.session.surface.replaceGeneration, 0);
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual(logs.info, []);
  assert.deepEqual(logs.warn, []);
  // The untouched budget still permits a later attempt that does make progress.
  advance = true;
  const progressed = await finish(ctx, payload);
  assert.deepEqual(progressed.value, { kind: "retry" });
  assert.equal(progressed.nextCalls, 0);
  assert.equal(calls.length, 2);
  assert.equal(engine.overflowRetries.get(agent), 1);
});

test("a compaction error without durable progress passes through and leaves the budget untouched", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  let advance = false;
  const calls = recordCompaction(engine, (target) => {
    if (advance) {
      target.session.surface.replaceGeneration += 1;
      return FAKE_RESULT;
    }
    throw new Error("compiler exploded");
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  const failed = await finish(ctx, payload);
  assert.strictEqual(failed.value, INNER_RESULT);
  assert.equal(failed.nextCalls, 1);
  assert.equal(calls.length, 1);
  assert.equal(agent.session.surface.replaceGeneration, 0);
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0], /^context-overflow compaction failed: compiler exploded; preserving the original request error$/);
  assert.deepEqual(logs.info, []);
  // A failure that made no durable progress did not spend the retry.
  advance = true;
  const recovered = await finish(ctx, payload);
  assert.deepEqual(recovered.value, { kind: "retry" });
  assert.equal(recovered.nextCalls, 0);
  assert.equal(calls.length, 2);
  assert.equal(engine.overflowRetries.get(agent), 1);
});

test("a compaction error after durable progress retries from the replacement surface and spends one retry", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    throw new Error("commit hiccup");
  });
  const payload = overflowPayload(agent, new AbortController().signal, "error");
  const failed = await finish(ctx, payload);
  assert.deepEqual(failed.value, { kind: "retry" });
  assert.equal(failed.nextCalls, 0);
  assert.equal(calls.length, 1);
  assert.equal(agent.session.surface.replaceGeneration, 1);
  assert.equal(engine.overflowRetries.get(agent), 1);
  assert.deepEqual(logs.info, []);
  assert.equal(logs.warn.length, 1);
  assert.match(logs.warn[0], /^context-overflow compaction failed after durable surface progress: commit hiccup; retrying from the replacement surface$/);
  // That durable-progress retry spent the default budget.
  const after = await finish(ctx, payload);
  assert.strictEqual(after.value, INNER_RESULT);
  assert.equal(after.nextCalls, 1);
  assert.equal(calls.length, 1);
});

test("cancellation during a failing compaction prevents retry even after durable progress", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  const controller = new AbortController();
  const calls = recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    controller.abort();
    throw new Error("aborted mid-flight");
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, controller.signal, "aborted"));
  assert.strictEqual(value, INNER_RESULT);
  assert.equal(nextCalls, 1);
  assert.equal(calls.length, 1);
  assert.equal(agent.session.surface.replaceGeneration, 1);
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual(logs.info, []);
  assert.deepEqual(logs.warn, ["context-overflow compaction failed: aborted mid-flight; cancellation prevents retry"]);
});

test("cancellation while a successful compaction runs passes through instead of retrying", async () => {
  const { ctx, engine, logs } = createHarness({});
  const agent = stubAgent();
  const controller = new AbortController();
  recordCompaction(engine, (target) => {
    target.session.surface.replaceGeneration += 1;
    controller.abort();
    return FAKE_RESULT;
  });
  const { value, nextCalls } = await finish(ctx, overflowPayload(agent, controller.signal, "error"));
  assert.strictEqual(value, INNER_RESULT);
  assert.equal(nextCalls, 1);
  assert.equal(agent.session.surface.replaceGeneration, 1);
  assert.equal(engine.overflowRetries.get(agent), undefined);
  assert.deepEqual(logs.info, []);
  assert.deepEqual(logs.warn, []);
});
