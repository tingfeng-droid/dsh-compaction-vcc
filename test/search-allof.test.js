/**
 * `search` `allOf` cross-line literal conjunction: body-wide literal lowercase
 * substring terms ANDed with regex `pattern`, cross-event decoy exclusion,
 * literal-vs-regex and CR/whitespace bounds, byte-identity when omitted,
 * exact post-page-full counts and fixed-window paging, tool schema and
 * `SEARCH_INVALID_ALLOF` error mapping.
 *
 * @module dsh-compaction-vcc/test/search-allof
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createUserMessage, HarnessError } from "@deepseek-ai/dsh-llm";
import { projectMessageText } from "../src/recall.js";
import { InvalidSearchAllOfError, searchSession } from "../src/search.js";
import { defineSearchTool, resolveConfig as resolveToolConfig } from "../src/tool.js";
import { makeSession } from "./helpers/session.js";

const CFG = { maxRecallTokens: 16000, maxSearchHits: 50 };

function makeStubSession(events) {
  return {
    snapshotEvents: () => events.slice(),
    eventAt: (seq) => events.find((e) => e?.seq === seq),
    deriveEventMessage: (event) => {
      if (event === null || event === undefined) return null;
      if (event.type === "user/message") {
        if (Array.isArray(event.data?.content)) return { role: "user", content: event.data.content };
        return { role: "user", content: [{ type: "text", text: String(event.data?.content) }] };
      }
      if (event.type === "assistant/message") return event.data?.message ?? null;
      return null;
    }
  };
}

function u(seq, text) {
  return { seq, type: "user/message", data: { content: [{ type: "text", text }] } };
}

function oracleJointSeqs(session, patternSource, terms, afterSeq = 0, throughSeq = Infinity) {
  const re = new RegExp(patternSource, "iu");
  const lowered = terms.map((t) => t.replace(/\r/g, "").toLowerCase());
  const out = [];
  for (const e of session.snapshotEvents()) {
    if (e.seq <= afterSeq || e.seq > throughSeq) continue;
    const msg = session.deriveEventMessage(e);
    const body = msg !== null ? projectMessageText(msg) : `[${e.type}]\n${JSON.stringify(e.data ?? null)}`;
    const lowerBody = body.toLowerCase();
    if (body.split("\n").some((line) => re.test(line)) && lowered.every((t) => lowerBody.includes(t))) out.push(e.seq);
  }
  return out.sort((a, b) => a - b);
}

test("allOf matches across different lines of the same event body and excludes cross-event decoys", () => {
  const session = makeStubSession([
    u(1, "alpha label\nmiddle filler\nbeta token"),
    u(2, "alpha label only here"),
    u(3, "beta token only here"),
    u(4, "alpha label\nBETA\nGamma token"),
    u(5, "alpha label with beta inline")
  ]);
  const unpaged = searchSession(session, "alpha", CFG, { allOf: ["beta"] });
  assert.equal(unpaged.totalMatches, 3);
  assert.deepEqual(unpaged.hits.map((h) => h.seq), [1, 4, 5]);
  assert.match(unpaged.text, /allOf conjunction/u);

  // Only pattern-matching lines are rendered, never the allOf-only lines:
  const seq1Hit = unpaged.hits.find((h) => h.seq === 1);
  assert.ok(seq1Hit.text.includes("alpha label"));
  assert.ok(!seq1Hit.text.includes("beta token"), "allOf-only line must not be rendered");

  const multi = searchSession(session, "alpha", CFG, { allOf: ["BETA", "gAmMa"] });
  assert.deepEqual(multi.hits.map((h) => h.seq), [4], "every allOf term is required (case-insensitive)");

  const absent = searchSession(session, "alpha", CFG, { allOf: ["beta", "missing-third-term"] });
  assert.equal(absent.totalMatches, 0);
  assert.deepEqual(absent.hits, []);
});

test("allOf searches full projected body including [tool-call name] headers without rendering them", () => {
  const session = makeStubSession([
    {
      seq: 7,
      type: "assistant/message",
      data: { message: { role: "assistant", content: [{ type: "tool-call", name: "deployShell", arguments: '{"cmd":"run"}' }, { type: "text", text: "anchor result" }] } }
    }
  ]);
  const hit = searchSession(session, "anchor", CFG, { allOf: ["deployshell"] });
  assert.equal(hit.totalMatches, 1);
  assert.ok(!hit.text.includes("tool-call"), "header line itself is not a pattern match and stays unrendered");
});

test("allOf terms are literal (never regex) while pattern stays regex, with lowercase-fold (not /iu fold) casing", () => {
  const lit = searchSession(makeStubSession([u(1, "anchor\na.b"), u(2, "anchor\naXb")]), "a.b", CFG, { allOf: ["a.b"] });
  assert.equal(lit.totalMatches, 1, "regex pattern a.b matches both, literal allOf a.b only matches literal dot");
  assert.equal(lit.hits[0].seq, 1);

  const sigma1 = searchSession(makeStubSession([u(1, "anchor\nς")]), "anchor", CFG, { allOf: ["σ"] });
  assert.equal(sigma1.totalMatches, 0, "toLowerCase substring match keeps ς distinct from σ (unlike /iu)");
  const sigma2 = searchSession(makeStubSession([u(1, "anchor\nΟΣ")]), "anchor", CFG, { allOf: ["ος"] });
  assert.equal(sigma2.totalMatches, 1, "ΟΣ lowercases to ος (final sigma)");
});

test("allOf strips CR from terms, keeps non-whitespace boundary spaces literal, and rejects invalid inputs", () => {
  const crlf = searchSession(makeStubSession([u(1, "alpha\r\nbeta")]), "alpha", CFG, { allOf: ["alpha\r\nbeta"] });
  assert.equal(crlf.totalMatches, 1, "CR in multi-line allOf term stripped to match sanitize() output");
  const spaced = makeStubSession([u(1, "beta"), u(2, " beta ")]);
  assert.deepEqual(searchSession(spaced, "beta", CFG, { allOf: [" beta "] }).hits.map((h) => h.seq), [2], "leading/trailing spaces stay literal");

  const badInputs = [
    [],
    Array.from({ length: 9 }, (_, i) => `t${i}`),
    [""],
    [" "],
    ["\r"],
    ["x".repeat(501)],
    [123],
    [null],
    ["ok", undefined],
    "beta",
    new Array(1_000_000)
  ];
  for (const allOf of badInputs) {
    assert.throws(() => searchSession(makeStubSession([u(1, "beta ok")]), "beta", CFG, { allOf }), InvalidSearchAllOfError, `expected InvalidSearchAllOfError for ${String(allOf?.length ?? typeof allOf)}`);
  }
});

test("omitted allOf and explicit allOf:undefined are deep-equal (byte-identical) in unpaged and paged modes", () => {
  const session = makeStubSession(Array.from({ length: 8 }, (_, i) => u(i + 1, `alpha row ${i}\nbeta`)));
  const plainU = searchSession(session, "alpha", CFG);
  const undefU = searchSession(session, "alpha", CFG, { allOf: undefined });
  assert.deepEqual(undefU, plainU);
  assert.ok(!plainU.text.includes("allOf conjunction"));

  const plainP = searchSession(session, "alpha", CFG, { afterSeq: 2, throughSeq: 6 });
  const undefP = searchSession(session, "alpha", CFG, { afterSeq: 2, throughSeq: 6, allOf: undefined });
  assert.deepEqual(undefP, plainP);
  assert.ok(!plainP.text.includes("allOf conjunction"));
});

test("paged allOf keeps exact totalMatches/omitted after pageFull and walks without gaps or duplicates", () => {
  // 4 joint hits (seqs 1,2,7,9), plus pattern-only non-joint events at 3,4,5,6,8,10 that
  // land AFTER pageFull if page 1 fills after seqs 1 and 2. Small budget packs 2 blocks.
  const events = [
    u(1, "alpha\nbeta one"),
    u(2, "alpha\nbeta two"),
    u(3, "alpha pattern-only line"),
    u(4, "alpha another pattern-only line with extra length to consume count logic"),
    u(5, "alpha more pattern-only text"),
    u(6, "alpha more pattern-only text"),
    u(7, "alpha\nbeta three"),
    u(8, "alpha tail"),
    u(9, "alpha\nbeta four"),
    u(10, "alpha tail two")
  ];
  const session = makeStubSession(events);
  const oracle = oracleJointSeqs(session, "alpha", ["beta"]);
  assert.deepEqual(oracle, [1, 2, 7, 9]);
  // Use maxSearchHits:2 to force pageFull after 2 hits regardless of token width:
  const cfg = { maxRecallTokens: 16000, maxSearchHits: 2 };
  const p1 = searchSession(session, "alpha", cfg, { afterSeq: 0, throughSeq: 10, allOf: ["beta"] });
  assert.deepEqual(p1.hits.map((h) => h.seq), [1, 2]);
  assert.equal(p1.totalMatches, 4, "post-page-full events matching pattern but not allOf must NOT inflate totalMatches");
  assert.equal(p1.omitted, 2);
  assert.equal(p1.nextAfterSeq, 2);
  assert.match(p1.text, /repeat the same pattern and allOf/u);

  // Full multi-page walk with pinned throughSeq and identical allOf:
  const seen = [];
  let after = 0;
  let lastPage;
  for (let hop = 0; hop < 10; hop += 1) {
    const page = searchSession(session, "alpha", { maxRecallTokens: 16000, maxSearchHits: 2 }, { afterSeq: after, throughSeq: 10, allOf: ["beta"] });
    seen.push(...page.hits.map((h) => h.seq));
    lastPage = page;
    if (page.nextAfterSeq === undefined) break;
    after = page.nextAfterSeq;
  }
  assert.deepEqual(seen, oracle, "paged allOf walk visits exact joint seqs once each");
  assert.equal(lastPage.omitted, 0);
  assert.match(lastPage.text, /no next afterSeq/u);
});

test("search tool registers allOf array schema, keeps unpaged shape without cursors, and maps errors", async () => {
  const tool = defineSearchTool(resolveToolConfig({}));
  assert.deepEqual(tool.parameters.required, ["pattern"]);
  assert.equal(tool.parameters.properties.allOf.type, "array");
  assert.equal(tool.parameters.properties.allOf.items.type, "string");
  assert.match(tool.parameters.properties.allOf.description, /literal/u);
  assert.match(tool.parameters.properties.allOf.description, /1-8/u);
  assert.match(tool.description, /allOf/u);
  assert.match(tool.description, /literal/u);

  const session = makeStubSession([
    u(1, "job_id=abc123\nstatus=done"),
    u(2, "job_id=def456\nstatus=queued"),
    u(3, "job_id=ghi789\nother=1\nstatus=done"),
    u(4, "job_id=jkl012\nstatus=done")
  ]);
  const exec = { agent: { session } };

  const out = await tool.execute({ pattern: "job_id=", allOf: ["status=done"] }, exec);
  assert.deepEqual(Object.keys(out).sort(), ["omitted", "pattern", "text", "tokens", "totalMatches", "truncated"], "allOf alone without cursors stays unpaged");
  assert.equal(out.totalMatches, 3);
  assert.ok(out.text.startsWith('[search "job_id=": 3 matching event(s)]'));
  assert.ok(!("throughSeq" in out) && !("nextAfterSeq" in out));

  // Tool-driven paged walk repeating pattern + allOf + throughSeq:
  const p1 = await tool.execute({ pattern: "job_id=", allOf: ["status=done"], afterSeq: 0 }, exec);
  assert.equal(p1.throughSeq, 4);
  assert.ok(!("nextAfterSeq" in p1) && p1.omitted === 0);

  for (const allOf of [[], [" "], ["x".repeat(501)], Array.from({ length: 9 }, (_, i) => `k${i}`)]) {
    await assert.rejects(tool.execute({ pattern: "job_id=", allOf }, exec), (e) => e instanceof HarnessError && e.code === "SEARCH_INVALID_ALLOF");
  }
  await assert.rejects(tool.execute({ pattern: "job_id=", allOf: "status=done" }, exec), (e) => e.code === "INVALID_ARGS");
  await assert.rejects(tool.execute({ pattern: "job_id=", allOf: [123] }, exec), (e) => e.code === "INVALID_ARGS");
});

test("allOf works on real host sessions via makeSession", () => {
  const seed = [{ type: "turn/start", seq: 0, time: 1, data: { turn: 1 } }];
  const bodies = ["alpha start\nbeta end", "alpha only", "beta only", "alpha mid\nbeta end"];
  bodies.forEach((text, i) => {
    seed.push({
      type: "user/message",
      seq: i + 1,
      time: 2 + i,
      data: createUserMessage({ content: [{ type: "text", text }], source: { kind: "user" } }),
      surfaceOp: "append"
    });
  });
  const session = makeSession("sessAllOfReal", seed);
  const res = searchSession(session, "alpha", CFG, { allOf: ["beta"] });
  assert.deepEqual(res.hits.map((h) => h.seq), [1, 4]);
  const page = searchSession(session, "alpha", CFG, { afterSeq: 0, allOf: ["beta"] });
  assert.deepEqual(page.hits.map((h) => h.seq), [1, 4]);
  assert.equal(page.throughSeq >= 4, true);
});
