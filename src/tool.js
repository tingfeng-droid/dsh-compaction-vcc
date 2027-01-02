/**
 * Model-facing same-session recall tools for `dsh-compaction-vcc`.
 *
 * Two complementary entry points over the durable session log:
 *
 *   - `recall` — restore the exact original content of earlier events by a
 *     typed reference: `type: "seq"` for `(seq N)` / `(seqs A-B)` markers,
 *     `type: "result"` for the `result N` pointer on a tool-call one-liner,
 *     `type: "checkpoint"` for a `[checkpoint N]` elision line. Optional
 *     `query` (literal text) and `offset` (char offset) seek/page deep inside
 *     a single large event without dumping its head repeatedly.
 *   - `search` — keyword/regex search over the log. Returns the matching
 *     events with their `(seq N)` pointers and match windows on very long
 *     lines, so the agent can then call `recall` to restore or seek into them.
 *
 * Neither call does a model round-trip and neither paraphrases: the log is
 * append-only, so the output is always the original content.
 *
 * Registered as the `recall` and `search` tools on any context providing
 * `tools`.
 *
 * ⚠️ 2026-12-13 (host 0.3.0) — both tools declare `host: "independent"`.
 * Host 0.3.0 made the tool execution machine an explicit part of the
 * registration contract: `ToolDefinition.host` chooses between `'bound'`,
 * `'explicit'` and `'independent'`, and an OMITTED `host` means "this tool runs
 * only on the local host", so any call that carries a host target is refused
 * with `HOST_UNSUPPORTED` BEFORE the policy pipeline. 0.2.x had no such field
 * at all (see dsh-tools 0.2.2 `contracts.d.ts`, which declares no `host`, no
 * `resolveHost` and no `ToolHostMode`), so nothing here was needed before.
 * These two tools read the calling agent's durable session log — a resource
 * that belongs to the agent, not to the machine a call runs on — so their
 * effect genuinely does not depend on the target host. Declaring
 * `'independent'` states that, and keeps them callable from a PTC program whose
 * enclosing execution is prepared for another host instead of failing as an
 * unsupported host.
 * @module dsh-compaction-vcc/tool
 */
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { DEFAULT_MAX_RECALL_TOKENS, recallSession, resolveRecallReference, validateRecallSeekOptions } from "./recall.js";
import { DEFAULT_MAX_SEARCH_HITS, InvalidSearchAllOfError, InvalidSearchCursorError, InvalidSearchPatternError, searchSession } from "./search.js";

export const name = "tool-recall";
export const inject = ["tools"];

/** Validate and default the tool plugin configuration. */
export function resolveConfig(config = {}) {
  const maxRecallTokens = config.maxRecallTokens ?? DEFAULT_MAX_RECALL_TOKENS;
  const maxSearchHits = config.maxSearchHits ?? DEFAULT_MAX_SEARCH_HITS;
  if (typeof maxRecallTokens !== "number" || !Number.isInteger(maxRecallTokens) || maxRecallTokens <= 0) throw new Error("ToolRecallConfig: maxRecallTokens must be a positive integer");
  if (typeof maxSearchHits !== "number" || !Number.isInteger(maxSearchHits) || maxSearchHits <= 0) throw new Error("ToolRecallConfig: maxSearchHits must be a positive integer");
  return { maxRecallTokens, maxSearchHits };
}

const RECALL_DESCRIPTION = "Restore the exact original content of earlier events in THIS conversation by a typed reference. type=\"seq\" with a seq selection id (\"3-7,15\", \"seq 12\", \"seqs 3-7\" — the checkpoint marker forms) restores those events; type=\"result\" with the \"result N\" pointer from a tool-call one-liner (\"result 3\" or \"3\") restores that tool result; type=\"checkpoint\" with an ordinal (\"1\" = oldest, as in a \"[checkpoint N]\" elision line) or a \"seq N\" pointer restores that checkpoint. Default calls return content verbatim up to maxRecallTokens (head-only truncation when budget-limited). For content deeper than one recall budget on a single event — e.g. a match found inside a huge line — pass optional query (literal non-regex substring, 1-500 chars) and/or offset (non-negative char offset into the projected message text) to get a bounded window plus a [window: ... next offset=B] receipt; pass next offset to page sequentially. The durable log is append-only, so recalled content is always original tokens. To find events by keyword or regex instead, use the search tool.";

const SEARCH_DESCRIPTION = "Search THIS conversation's durable event log by keyword or regular expression (case-insensitive, Unicode-aware). Every event ever recorded is searchable, including content elided or truncated by compaction checkpoints — the log is append-only and untouched. Returns the matching events with their (seq N) seq numbers and matching lines; single lines over 800 chars render a compact window around the match labelled [chars A-B of L] (offsets into the sanitized line). Optional cursor paging: pass afterSeq (integer >=0, 0 to start) to page matches in ascending seq order inside a fixed window (seq <= throughSeq; omit throughSeq on first paged call to use current log end, then pass the same throughSeq back so new log appends cannot extend the walk). While the final [search page ...] receipt shows next afterSeq=N, call again with that afterSeq and throughSeq; stop when the final receipt says no next afterSeq. Optional allOf (1-8 literal non-regex substrings, 1-500 chars each, case-insensitive lowercase match) restricts hits to events ALSO containing every allOf term somewhere in their body across different lines (only pattern lines are shown); repeat the same pattern and allOf (and throughSeq) on afterSeq pages. Narrow the pattern when a specific substring is known. If a hit is windowed or cut by budget, call recall with type:\"seq\", id set to the seq number, and optional query (literal text) or offset to seek/page the retained text. Escape regex special characters (e.g. use \\\\( for a literal parenthesis).";

const RECALL_OUTPUT = {
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", required: true },
      recalled: { type: "integer", required: true },
      missing: { type: "integer", required: true },
      skipped: { type: "integer", required: true },
      truncated: { type: "boolean", required: true },
      tokens: { type: "integer", required: true }
    }
  },
  render: (_args, value) => [{ type: "text", text: value.text }]
};

const SEARCH_OUTPUT = {
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", required: true },
      pattern: { type: "string", required: true },
      totalMatches: { type: "integer", required: true },
      omitted: { type: "integer", required: true },
      truncated: { type: "boolean", required: true },
      tokens: { type: "integer", required: true },
      throughSeq: { type: "integer" },
      nextAfterSeq: { type: "integer" }
    }
  },
  render: (_args, value) => [{ type: "text", text: value.text }]
};

/** Shared execution of one typed recall request against the calling agent. */
function executeRecall(exec, type, id, query, offset, resolved) {
  const agent = exec.agent;
  if (agent === undefined) throw new HarnessError("recall requires a calling agent with a session", "RECALL_AGENT_REQUIRED");
  const { selections, errors } = resolveRecallReference(agent.session, type, id);
  if (errors.length > 0) throw new HarnessError(`invalid ${type} recall: ${errors.join("; ")}`, "RECALL_INVALID_SELECTION");
  const seekProvided = query !== undefined || offset !== undefined;
  let windowOptions;
  if (seekProvided) {
    try {
      validateRecallSeekOptions({ query, offset });
    } catch (error) {
      throw new HarnessError(error instanceof Error ? error.message : String(error), "RECALL_INVALID_SELECTION");
    }
    windowOptions = { ...(query !== undefined ? { query } : {}), ...(offset !== undefined ? { offset } : {}) };
  }
  const recalled = seekProvided
    ? recallSession(agent.session, selections, resolved, windowOptions)
    : recallSession(agent.session, selections, resolved);
  return {
    text: recalled.text,
    recalled: recalled.recalled,
    missing: recalled.missing,
    skipped: recalled.skipped,
    truncated: recalled.truncated,
    tokens: recalled.tokens
  };
}

/**
 * Build the typed `recall` tool definition against one resolved config.
 * @param resolved - validated `{ maxRecallTokens, maxSearchHits }`.
 * @returns a registry-ready ToolDefinition.
 */
export function defineRecallTool(resolved) {
  return defineTool({
    name: "recall",
    description: RECALL_DESCRIPTION,
    host: "independent",
    parameters: {
      type: {
        type: "string",
        required: true,
        enum: ["seq", "result", "checkpoint"],
        description: 'Reference type: "seq" for events by sequence number, "result" for a tool result by its `result N` pointer, "checkpoint" for a whole checkpoint by ordinal or seq.'
      },
      id: {
        type: "string",
        required: true,
        description: 'Type-dependent reference: "3-7,15" / "seq 12" for seq; "result 3" or "3" for result; "1" / "checkpoint 1" or "seq 12345" for checkpoint.'
      },
      query: {
        type: "string",
        description: "Optional literal (non-regex, case-insensitive) substring of 1-500 chars to seek inside recalled text; returns a bounded window around the first match at/after offset."
      },
      offset: {
        type: "integer",
        description: "Optional non-negative character offset into projected message text (excluding [seq N: role] header) to seek or page from; pass [window:] next offset to read the next page."
      }
    },
    output: RECALL_OUTPUT,
    execute: (args, exec) => executeRecall(exec, args.type, args.id, args.query, args.offset, resolved),
    presentCall: (args) => ({
      card: "generic",
      title: "Recall events",
      kind: "read",
      rawInput: `${args.type} ${args.id}`
    })
  });
}

/**
 * Build the `search` (grep) tool definition against one resolved config.
 * @param resolved - validated `{ maxRecallTokens, maxSearchHits }`.
 * @returns a registry-ready ToolDefinition.
 */
export function defineSearchTool(resolved) {
  return defineTool({
    name: "search",
    description: SEARCH_DESCRIPTION,
    host: "independent",
    parameters: {
      pattern: {
        type: "string",
        required: true,
        description: "Keyword or regular expression to search for (case-insensitive). Escape regex special characters."
      },
      afterSeq: {
        type: "integer",
        description: "Optional non-negative integer exclusive seq lower bound. Pass 0 to start paged search. Omit for unpaged search."
      },
      throughSeq: {
        type: "integer",
        description: "Optional non-negative integer inclusive seq upper bound for paged windows (seq <= throughSeq). Omit on first paged call to use current log end."
      },
      allOf: {
        type: "array",
        items: { type: "string" },
        description: "Optional 1-8 literal (not regex) non-whitespace substrings of 1-500 chars each (case-insensitive lowercase match). Event must match pattern AND contain every allOf term anywhere in its projected body (different lines allowed; includes [tool-call name] headers). Only pattern-matching lines are rendered; repeat the same pattern and allOf on afterSeq pages."
      }
    },
    output: SEARCH_OUTPUT,
    execute(args, exec) {
      const agent = exec.agent;
      if (agent === undefined) throw new HarnessError("search requires a calling agent with a session", "RECALL_AGENT_REQUIRED");
      let result;
      try {
        const hasAfter = Object.hasOwn(args, "afterSeq") && args.afterSeq !== undefined;
        const hasThrough = Object.hasOwn(args, "throughSeq") && args.throughSeq !== undefined;
        const hasAllOf = Object.hasOwn(args, "allOf") && args.allOf !== undefined;
        result = searchSession(
          agent.session,
          args.pattern,
          resolved,
          hasAfter || hasThrough || hasAllOf
            ? { ...(hasAfter ? { afterSeq: args.afterSeq } : {}), ...(hasThrough ? { throughSeq: args.throughSeq } : {}), ...(hasAllOf ? { allOf: args.allOf } : {}) }
            : undefined
        );
      } catch (error) {
        if (error instanceof InvalidSearchPatternError) throw new HarnessError(error.message, "SEARCH_INVALID_PATTERN", { cause: error });
        if (error instanceof InvalidSearchCursorError) throw new HarnessError(error.message, "SEARCH_INVALID_CURSOR", { cause: error });
        if (error instanceof InvalidSearchAllOfError) throw new HarnessError(error.message, "SEARCH_INVALID_ALLOF", { cause: error });
        throw error;
      }
      const base = {
        text: result.text,
        pattern: result.pattern,
        totalMatches: result.totalMatches,
        omitted: result.omitted,
        truncated: result.truncated,
        tokens: result.tokens
      };
      return result.throughSeq !== undefined
        ? { ...base, throughSeq: result.throughSeq, ...(result.nextAfterSeq !== undefined ? { nextAfterSeq: result.nextAfterSeq } : {}) }
        : base;
    },
    presentCall: (args) => {
      const cursorParts = [];
      if (args.afterSeq !== undefined) cursorParts.push(`afterSeq ${args.afterSeq}`);
      if (args.throughSeq !== undefined) cursorParts.push(`throughSeq ${args.throughSeq}`);
      return {
        card: "generic",
        title: "Search history",
        kind: "read",
        rawInput: cursorParts.length > 0 ? `${args.pattern} (${cursorParts.join(", ")})` : args.pattern
      };
    }
  });
}

/**
 * Register the recall tools (`recall` restore + `search` grep).
 * @param ctx - context carrying the tools service.
 * @param config - `{ maxRecallTokens?, maxSearchHits? }`.
 * @returns the installed registrations' combined disposer.
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config);
  ctx.effect(() => {
    const disposers = [
      ctx.tools.register(defineRecallTool(resolved)),
      ctx.tools.register(defineSearchTool(resolved))
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

export { DEFAULT_MAX_RECALL_TOKENS, RECALL_DESCRIPTION, SEARCH_DESCRIPTION };
