/**
 * Regression tests for search/recall/compiler edge cases:
 * - 1-based and sparse durable session logs in searchSession
 * - `type: "result"` accepting `seq N`, safe-integer checks on result/checkpoint
 *   refs, and `recallSession` tolerating `event.data === undefined`
 * - `compileNoisePatterns` stripping repeated noise blocks (global flag)
 * - `sanitize` stripping OSC escape sequences (titles, hyperlinks) cleanly
 * @module dsh-compaction-vcc/test/search-recall-compiler-edges
 */
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NOISE_PATTERNS, compileNoisePatterns, sanitize, stripNoiseXml } from "../src/compiler.js";
import { DEFAULT_MAX_RECALL_TOKENS, recallSession, resolveRecallReference } from "../src/recall.js";
import { searchSession } from "../src/search.js";

const SEARCH_CONFIG = { maxRecallTokens: DEFAULT_MAX_RECALL_TOKENS, maxSearchHits: 50 };

function makeOneBasedSession(events) {
  return {
    snapshotEvents: () => events,
    eventAt: (seq) => events.find((event) => event.seq === seq),
    deriveEventMessage: (event) => {
      if (event.type === "user/message") return { role: "user", content: event.data.content };
      if (event.type === "tool/result") return { role: "tool", content: event.data.content };
      return null;
    }
  };
}

test("searchSession matches events in 1-based and sparse durable logs", () => {
  const session = makeOneBasedSession([
    { seq: 1, type: "turn/start", data: { turn: 1 } },
    { seq: 2, type: "user/message", data: { content: [{ type: "text", text: "alpha needle" }] } },
    { seq: 5, type: "tool/result", data: { content: [{ type: "text", text: "sparse needle" }] } },
    null
  ]);
  const result = searchSession(session, "needle", SEARCH_CONFIG);
  assert.equal(result.totalMatches, 2);
  assert.deepEqual(result.hits.map((hit) => hit.seq), [2, 5]);
  assert.match(result.hits[0].text, /^\[seq 2: user\]/u);
  assert.match(result.hits[1].text, /^\[seq 5: tool\]/u);
});

test("resolveRecallReference accepts 'seq N' for result and rejects unsafe/zero seqs", () => {
  const session = makeOneBasedSession([
    { seq: 3, type: "tool/result", data: { content: [{ type: "text", text: "ok" }] } },
    { seq: 7, type: "user/message", data: { source: { kind: "compact-checkpoint" }, content: [{ type: "text", text: "cp" }] } }
  ]);
  assert.deepEqual(resolveRecallReference(session, "result", "seq 3"), {
    selections: [{ start: 3, end: 3 }],
    errors: []
  });
  assert.deepEqual(resolveRecallReference(session, "result", "(seq 3)"), {
    selections: [{ start: 3, end: 3 }],
    errors: []
  });
  assert.match(resolveRecallReference(session, "result", "0").errors[0], /positive safe integer/u);
  assert.match(resolveRecallReference(session, "result", "9007199254740992").errors[0], /positive safe integer/u);
  assert.match(resolveRecallReference(session, "checkpoint", "seq 0").errors[0], /positive safe integer/u);
  assert.match(resolveRecallReference(session, "checkpoint", "seq 9007199254740992").errors[0], /positive safe integer/u);
});

test("recallSession renders log-only events with undefined data without throwing", () => {
  const session = makeOneBasedSession([
    { seq: 1, type: "session/marker", data: undefined }
  ]);
  const result = recallSession(session, [{ start: 1, end: 1 }], { maxRecallTokens: DEFAULT_MAX_RECALL_TOKENS });
  assert.equal(result.recalled, 1);
  assert.match(result.text, /\[seq 1: session\/marker\]\nnull/u);
});

test("stripNoiseXml removes every repeated occurrence of a configured noise wrapper", () => {
  const patterns = compileNoisePatterns(DEFAULT_NOISE_PATTERNS);
  const frozenPatterns = patterns.map((pattern) => Object.freeze(pattern));
  const input = [
    "<system-reminder>first</system-reminder>",
    "real question",
    "<system-reminder>second</system-reminder>",
    "<ide_opened_file>a.js</ide_opened_file>",
    "<ide_opened_file>b.js</ide_opened_file>"
  ].join("\n");
  assert.equal(stripNoiseXml(input, patterns), "real question");
  assert.equal(stripNoiseXml(input, frozenPatterns), "real question");
});

test("sanitize strips OSC escape sequences cleanly (BEL and ST terminators)", () => {
  assert.equal(sanitize("\x1b]0;Window Title\x07hello"), "hello");
  assert.equal(sanitize("\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\"), "link");
  // Unterminated OSC still must not swallow the rest of the text.
  assert.equal(sanitize("\x1b]0;unterminated"), "0;unterminated");
});
