/**
 * Tool-result excerpt budget and single-marker regression tests.
 * `excerptToolResult` must emit one elision marker and stay inside `budget`.
 * @module dsh-compaction-vcc/test/tool-result-excerpt-budget
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NOISE_PATTERNS,
  compileNodes,
  compileNoisePatterns,
  countTokens,
  excerptToolResult
} from "../src/compiler.js";

const CONFIG = {
  maxTokens: 8192,
  textTokens: 512,
  userTextTokens: 1024,
  toolCallTokens: 128,
  toolResultExcerptTokens: 64,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  toolKeyFields: {},
  toolArgTools: ["read", "bash"],
  hideTools: []
};

function assertNoLoneSurrogates(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, `lone high surrogate at ${i}`);
      i += 1;
    } else {
      assert.ok(!(code >= 0xdc00 && code <= 0xdfff), `lone low surrogate at ${i}`);
    }
  }
}

test("excerptToolResult emits one elision marker instead of three stacked markers", () => {
  const long = "alpha beta gamma delta ".repeat(2000);
  const out = excerptToolResult(long, 256, "seq 42");
  assert.equal((out.match(/\.\.\.\(elided from seq 42\)/gu) ?? []).length, 1, "exactly one elision marker");
  assert.ok(!out.includes("...(truncated from"), "no stacked truncate notice inside tool-result excerpt");
  assert.ok(!out.includes("...(elided before"), "no stacked elided-before notice inside tool-result excerpt");
});

test("excerptToolResult keeps output token count within budget across budgets and densities", () => {
  const samples = [
    "alpha beta gamma delta ".repeat(2000),
    "中文测试数据，需要压缩成摘要。".repeat(500),
    "😀".repeat(2000)
  ];
  for (const text of samples) {
    for (const budget of [1, 2, 3, 5, 8, 12, 16, 32, 64, 100, 256, 512]) {
      for (const ref of ["seq 2", "seq 123456", undefined]) {
        const out = excerptToolResult(text, budget, ref);
        assert.ok(countTokens(out) <= budget, `countTokens(${countTokens(out)}) must be <= budget ${budget} (ref ${ref})`);
        assertNoLoneSurrogates(out);
      }
    }
  }
});

test("excerptToolResult preserves head and tail anchors and small passthrough", () => {
  assert.equal(excerptToolResult("short result", 100, "seq 2"), "short result");
  const long = "HEAD_ANCHOR " + "filler word ".repeat(500) + " TAIL_ANCHOR";
  const out = excerptToolResult(long, 100, "seq 7");
  assert.ok(out.startsWith("HEAD_ANCHOR"), "head anchor survives");
  assert.ok(out.endsWith("TAIL_ANCHOR"), `tail anchor must be at very end: ${JSON.stringify(out.slice(-80))}`);
  assert.match(out, /\.\.\.\(elided from seq 7\)/u);
});

test("excerptToolResult keeps multilingual tail anchor intact", () => {
  const text = "😀".repeat(300) + "重要结尾TAIL";
  const out = excerptToolResult(text, 64, "seq 3");
  assert.ok(out.endsWith("重要结尾TAIL"));
  assertNoLoneSurrogates(out);
});

test("compileNodes tool-result body stays inside toolResultExcerptTokens budget", () => {
  const long = "工具输出内容 ".repeat(3000);
  const { entries } = compileNodes(
    [{ seq: 5, message: { role: "tool", toolCallId: "c1", content: [{ type: "text", text: long }] } }],
    { ...CONFIG, toolResultExcerptTokens: 64 }
  );
  const resultEntries = entries.filter((entry) => entry.kind === "result");
  assert.equal(resultEntries.length, 1);
  const text = resultEntries[0].text;
  const body = text.slice(text.indexOf("\n") + 1);
  assert.ok(countTokens(body) <= 64, `compiled tool-result body tokens ${countTokens(body)} <= 64`);
  assert.equal((text.match(/\.\.\.\(elided from /gu) ?? []).length, 1);
  assert.ok(!text.includes("...(truncated from seq 5)"), "no stacked truncate notice in compiled entry");
});

test("excerptToolResult content slices never exceed original token count on char-only cuts", () => {
  const text = "abcdefgh ".repeat(100);
  const budget = 150;
  assert.ok(countTokens(text) <= budget && text.length > budget * 4, "fixture triggers char-length-only branch");
  const out = excerptToolResult(text, budget, "seq 9");
  assert.ok(countTokens(out) <= budget);
  assert.match(out, /\.\.\.\(elided from seq 9\)/u);
  const [head, rest] = out.split("\n...(elided from seq 9)\n");
  const tail = rest;
  assert.ok(head.length > 0 && tail.length > 0, "both head and tail content retained");
  assert.ok(text.startsWith(head) && text.endsWith(tail), "head and tail are true prefix/suffix slices");
  assert.ok(head.length + tail.length <= text.length, "head and tail slices do not overlap");
});

test("excerptToolResult never leaves stray blank lines when head slice strips to empty", () => {
  // Heavy leading whitespace consumes head token slice so head strips to "" at small budgets.
  const whitespaceHeavy = "   ".repeat(40) + "word ".repeat(100) + "end";
  for (const budget of [10, 12, 14, 16, 24, 32, 64]) {
    const out = excerptToolResult(whitespaceHeavy, budget, "seq 11");
    assert.ok(!out.startsWith("\n"), `no leading newline for budget ${budget}: ${JSON.stringify(out)}`);
    assert.ok(!out.includes("\n\n"), `no double newline for budget ${budget}: ${JSON.stringify(out)}`);
    assert.ok(countTokens(out) <= budget, `budget ${budget} respected`);
  }
});
