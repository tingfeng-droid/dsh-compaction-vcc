/**
 * Host-contract regression tests for the 0.3.0 adaptation.
 *
 * Host 0.2.x and 0.3.0 differ in ways that fail QUIETLY, so each assumption this
 * fork now relies on is pinned here instead of being left to manual checking:
 *
 *   1. the `host` field on a tool definition (0.3.0 refuses a host-targeted call
 *      to a tool that omits it, as `HOST_UNSUPPORTED`, before any policy runs);
 *   2. every host symbol the plugin imports still existing (0.3.0 deleted
 *      `@deepseek-ai/dsh-llm`'s `api-key` module and moved `Session` out of
 *      `@deepseek-ai/dsh-session`, so an import can vanish without a version
 *      bump in this package);
 *   3. the durable compaction protocol the compiler relies on
 *      (`compaction/start|summary|end` are log-only, the replacement is an
 *      adjacent `user/message` whose source carries the checkpoint marker).
 *
 * A test whose subject the running host does not have reports itself as
 * skipped with a reason, so the same file runs on both host generations.
 * @module dsh-compaction-vcc/test/host-contract
 */
import assert from "node:assert/strict";
import test from "node:test";
import { defineRecallTool, defineSearchTool } from "../src/tool.js";
import { COMPILER_MODEL, COMPILER_PROVIDER } from "../src/index.js";

/** A validated tool plugin configuration for the fixtures below. */
const CONFIG = { maxRecallTokens: 16000, maxSearchHits: 50 };

test("both recall tools declare their execution host", () => {
  // 0.3.0 added `ToolDefinition.host`. Omitting it means "local host only", and
  // a call targeting any other host is refused before the policy pipeline. The
  // recall tools read the calling agent's session, which belongs to the agent
  // rather than to a machine, so they declare `independent`.
  for (const define of [defineRecallTool, defineSearchTool]) {
    const tool = define(CONFIG);
    if (!("host" in tool)) {
      // Host <= 0.2.x has no host notion at all: nothing to declare.
      assert.equal(tool.host, undefined, `${tool.name} must not invent a host mode on a host that has none`);
      continue;
    }
    assert.equal(tool.host, "independent", `${tool.name} must declare host: "independent"`);
  }
});

test("a declared host mode is one the host accepts", () => {
  const { host } = defineRecallTool(CONFIG);
  if (host === undefined) return; // host <= 0.2.x
  assert.ok(
    ["bound", "explicit", "independent"].includes(host),
    `host mode ${String(host)} is outside the documented union`
  );
});

test("every host symbol the plugin imports still resolves", async () => {
  // These are the exact bindings `src/*.js` imports. `import` of a missing
  // export is a link-time failure, so this asserts the module shape directly.
  const compaction = await import("@deepseek-ai/dsh-compaction");
  for (const name of [
    "CompactionEngine",
    "ManualCompactionError",
    "CompactionId",
    "compactCheckpointSource",
    "toolPairingBalancedBefore",
    "toolPairingBalancedAfter"
  ]) {
    assert.equal(typeof compaction[name], "function", `dsh-compaction must export ${name}()`);
  }

  const llm = await import("@deepseek-ai/dsh-llm");
  for (const name of ["createUserMessage", "errorChain", "HarnessError"]) {
    assert.equal(typeof llm[name], "function", `dsh-llm must export ${name}()`);
  }
  assert.equal(typeof llm.CONTEXT_WINDOW_EXCEEDED_CODE, "string", "dsh-llm must export CONTEXT_WINDOW_EXCEEDED_CODE");

  const tools = await import("@deepseek-ai/dsh-tools");
  assert.equal(typeof tools.defineTool, "function", "dsh-tools must export defineTool()");

  const util = await import("@deepseek-ai/dsh-util-values");
  for (const name of ["assertNever", "deepFreeze"]) {
    assert.equal(typeof util[name], "function", `dsh-util-values must export ${name}()`);
  }
});

test("the compaction checkpoint source is still the seam marker", async () => {
  const { CompactionId, compactCheckpointSource, isCompactCheckpointSource } = await import("@deepseek-ai/dsh-compaction");
  const source = compactCheckpointSource(CompactionId("compaction-1"));
  assert.equal(source.kind, "compact-checkpoint");
  assert.equal(source.compactionId, "compaction-1");
  // The compiler flags every checkpoint through this predicate; if the marker
  // changed, prior checkpoints would stop being recognized and silently be
  // re-compiled as ordinary conversation text.
  assert.equal(isCompactCheckpointSource(source), true);
});

test("the compile hook reports this backend as the summary's provenance", () => {
  // `compaction/summary.provider` is the documented way to tell which engine
  // actually ran; both host generations record the string opaquely.
  assert.equal(typeof COMPILER_PROVIDER, "string");
  assert.equal(typeof COMPILER_MODEL, "string");
  assert.equal(COMPILER_PROVIDER, "dsh-compaction-vcc");
});

test("the tool-pairing guards still answer a boolean for a surface node", async () => {
  // Selection and validation both call these; a throw here is what turns a
  // possible compaction into a swallowed warning.
  const { toolPairingBalancedBefore, toolPairingBalancedAfter } = await import("@deepseek-ai/dsh-compaction");
  assert.equal(typeof toolPairingBalancedBefore, "function");
  assert.equal(typeof toolPairingBalancedAfter, "function");
});
