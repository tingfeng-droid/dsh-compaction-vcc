import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NOISE_PATTERNS, compileNoisePatterns, compileRegion, estimateEntryTokens } from "../src/compiler.js";

const CONFIG = {
  textTokens: 8,
  userTextTokens: 8,
  toolCallTokens: 8,
  toolResultExcerptTokens: 16,
  maxTokens: 200,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  hideTools: []
};

function bigRegion() {
  const nodes = [];
  for (let i = 0; i < 30; i += 1) {
    nodes.push({
      seq: 100 + i * 2,
      message: { role: "assistant", content: [{ type: "tool-call", id: `k${i}`, name: "read", arguments: JSON.stringify({ file_path: `f${i}.js` }) }] }
    });
    nodes.push({
      seq: 101 + i * 2,
      message: { role: "tool", toolCallId: `k${i}`, content: [{ type: "text", text: `output of f${i} ${" ".repeat(20)}` }] }
    });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "final question here" }] } });
  return nodes;
}

test("Phase B summary-marker unshift never leaves region over maxTokens when rows remain droppable", () => {
  const nodes = bigRegion();
  for (const maxTokens of [120, 130, 140, 150, 160, 180, 200, 210, 220]) {
    const out = compileRegion(nodes, { ...CONFIG, maxTokens });
    assert.equal(out.capped, true);
    assert.ok(out.stats.tokens <= maxTokens, `maxTokens=${maxTokens}: stats.tokens=${out.stats.tokens} over cap`);
    assert.equal(out.entries[out.entries.length - 1].text, "[user]\nfinal question here");
  }
});

test("post-marker over-cap floor leaves only summary markers + newest and exact token accounting", () => {
  const nodes = [];
  for (let i = 0; i < 8; i += 1) {
    nodes.push({
      seq: 50 + i,
      message: {
        role: "user",
        source: { kind: "compact-checkpoint", compactionId: `c${i}` },
        content: [{ type: "text", text: `checkpoint body ${i} ${"detail ".repeat(30)}` }]
      }
    });
    nodes.push({
      seq: 100 + i,
      message: { role: "assistant", content: [{ type: "text", text: `reply ${i} ${"context ".repeat(30)}` }] }
    });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "latest question survives" }] } });
  const checkpointOrdinals = new Map(nodes.filter((n) => n.seq < 100).map((n, i) => [n.seq, i + 1]));
  for (const maxTokens of [40, 48, 60, 72, 90, 110]) {
    const a = compileRegion(nodes, { ...CONFIG, maxTokens, checkpointOrdinals });
    const b = compileRegion(nodes, { ...CONFIG, maxTokens, checkpointOrdinals });
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.stats.tokens, a.entries.reduce((sum, e) => sum + estimateEntryTokens(e.text), 0));
    if (a.stats.tokens > maxTokens) {
      assert.ok(a.capped);
      const nonMarkerBeforeLast = a.entries.slice(0, -1).filter((e) => e.kind !== "marker");
      assert.equal(nonMarkerBeforeLast.length, 0);
      assert.equal(a.entries.at(-1).seq, 200, "newest entry itself is never dropped at the floor");
      const expectedLast = maxTokens < 58 ? "[user]\n[seq 200: middle elided — recall]" : "[user]\nlatest question survives";
      assert.equal(a.entries.at(-1).text, expectedLast, `Last Resort newest text at floor cap ${maxTokens}`);
    }
  }
});

test("rebuilt Phase B marker keeps checkpoint pointers exact across dense caps (incl. floor branch)", () => {
  const nodes = [];
  for (let i = 0; i < 8; i += 1) {
    nodes.push({
      seq: 50 + i,
      message: {
        role: "user",
        source: { kind: "compact-checkpoint", compactionId: `c${i}` },
        content: [{ type: "text", text: `checkpoint body ${i} ${"detail ".repeat(30)}` }]
      }
    });
    nodes.push({
      seq: 100 + i,
      message: { role: "assistant", content: [{ type: "text", text: `reply ${i} ${"context ".repeat(30)}` }] }
    });
  }
  nodes.push({ seq: 200, message: { role: "user", content: [{ type: "text", text: "latest question survives" }] } });
  const checkpointOrdinals = new Map(nodes.filter((n) => n.seq < 100).map((n, i) => [n.seq, i + 1]));
  let floorBranchHits = 0;
  for (let maxTokens = 40; maxTokens <= 360; maxTokens += 2) {
    const out = compileRegion(nodes, { ...CONFIG, maxTokens, checkpointOrdinals });
    assert.equal(out.stats.tokens, out.entries.reduce((sum, e) => sum + estimateEntryTokens(e.text), 0));
    const survivingSeqs = new Set(out.entries.filter((e) => e.kind !== "marker").map((e) => e.seq));
    const summaryMarker = out.entries.find((e) => e.kind === "marker" && e.text.includes("earlier entries elided"));
    if (summaryMarker !== undefined) {
      assert.ok(summaryMarker.text.startsWith(`[${out.stats.elidedRows} earlier entries elided:`), `cap ${maxTokens}: header count must match elidedRows`);
    }
    for (const [seq, ordinal] of checkpointOrdinals) {
      const line = `[checkpoint ${ordinal}]`;
      if (survivingSeqs.has(seq)) {
        assert.ok(!summaryMarker?.text.split("\n").includes(line), `cap ${maxTokens}: surviving checkpoint ${ordinal} must not have stale marker line`);
      } else {
        assert.ok(summaryMarker?.text.split("\n").includes(line), `cap ${maxTokens}: dropped checkpoint ${ordinal} must keep recall line`);
      }
    }
    if (out.stats.tokens > maxTokens) {
      floorBranchHits += 1;
      assert.equal(out.entries.slice(0, -1).filter((e) => e.kind !== "marker").length, 0);
    }
  }
  assert.ok(floorBranchHits > 0, "sweep must exercise the documented marker-floor branch");
});
