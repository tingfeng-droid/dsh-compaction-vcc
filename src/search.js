/**
 * Keyword/regex search over the durable session log for `dsh-compaction-vcc`.
 *
 * The retrieval counterpart of the VCC-style compiler's `--grep` view: the
 * append-only session log is the full transcript, so this module scans every
 * event's projected content and returns the matching events with their
 * `(seq N)` pointers. An agent (or the `/recall` command) can then call
 * `recall` with any pointer to restore the exact original tokens.
 *
 * Short hit lines are rendered verbatim; single lines longer than
 * {@link SEARCH_LONG_LINE_CHARS} render a bounded window around their first
 * match (with char offsets into the sanitized line) so a match deep inside a
 * minified blob or base64 run is actually shown instead of being cut away by
 * the shared `maxRecallTokens` budget. Output is bounded by that budget and
 * the per-hit line cap; footer guidance stays honest whenever output was
 * windowed or budget-cut.
 *
 * @module dsh-compaction-vcc/search
 */
import { estimateEntryTokens, sanitize, truncateTokens } from "./compiler.js";
import { projectMessageText } from "./recall.js";
import { sessionEventAt, sessionEvents } from "./session-compat.js";

/** Default cap on the number of matching events shown in one result. */
export const DEFAULT_MAX_SEARCH_HITS = 50;
/** Default cap on shown matching lines per hit event. */
export const MAX_LINES_PER_HIT = 10;
/** Lines longer than this many chars render a match-centered window. */
export const SEARCH_LONG_LINE_CHARS = 800;
/** Characters of context before a long-line match's start in its window. */
const SEARCH_WINDOW_BEFORE = 200;
/** Target character span of one long-line window. */
const SEARCH_WINDOW_SPAN = 500;
/** Matches longer than this anchor the window near match end (where suffix literals sit). */
const SEARCH_WIDE_MATCH_CHARS = 300;

function avoidSplitStart(text, index) {
  if (index > 0 && index < text.length) {
    const prev = text.charCodeAt(index - 1);
    const cur = text.charCodeAt(index);
    if (prev >= 0xd800 && prev <= 0xdbff && cur >= 0xdc00 && cur <= 0xdfff) return index - 1;
  }
  return index;
}

function avoidSplitEnd(text, index) {
  if (index > 0 && index < text.length) {
    const prev = text.charCodeAt(index - 1);
    const cur = text.charCodeAt(index);
    if (prev >= 0xd800 && prev <= 0xdbff && cur >= 0xdc00 && cur <= 0xdfff) return index + 1;
  }
  return index;
}

/**
 * Render a bounded, surrogate-safe window around one match on a long sanitized
 * line using its exact match start index and length (never `indexOf(pattern.source)`
 * and never re-matching relabeled text).
 */
function windowLongLine(cleanLine, anchorIndex, matchLength) {
  // For wide/greedy spans (e.g. `a.*NEEDLE`), the specific literal usually sits at
  // the END of the match; place window end 120 chars past match end so both the
  // match tail and following context stay visible. Narrow matches anchor on start.
  const wide = matchLength > SEARCH_WIDE_MATCH_CHARS;
  const maxStart = Math.max(0, cleanLine.length - SEARCH_WINDOW_SPAN);
  const desiredStart = wide ? anchorIndex + matchLength + 120 - SEARCH_WINDOW_SPAN : anchorIndex - SEARCH_WINDOW_BEFORE;
  const rawStart = Math.min(maxStart, Math.max(0, desiredStart));
  const start = avoidSplitStart(cleanLine, rawStart);
  const end = avoidSplitEnd(cleanLine, Math.min(cleanLine.length, rawStart + SEARCH_WINDOW_SPAN));
  return `${start > 0 ? "…" : ""}${cleanLine.slice(start, end)}${end < cleanLine.length ? "…" : ""} [chars ${start}-${end} of ${cleanLine.length}]`;
}

/** A search pattern that cannot be compiled into a regular expression. */
export class InvalidSearchPatternError extends Error {
  /**
   * @param source - the raw pattern the user supplied.
   * @param reason - the regex compiler's message.
   */
  constructor(source, reason) {
    super(`invalid search pattern ${JSON.stringify(String(source))}: ${reason}`);
    this.source = String(source);
  }
}

/** An `afterSeq` or `throughSeq` value that is not a non-negative safe integer. */
export class InvalidSearchCursorError extends Error {
  /**
   * @param value - the invalid value supplied.
   * @param name - parameter name used in the message.
   */
  constructor(value, name = "afterSeq") {
    let label;
    try {
      label = String(value);
    } catch {
      label = Object.prototype.toString.call(value);
    }
    super(`invalid ${name} ${label}: expected a non-negative safe integer`);
    this.value = value;
  }
}

/** An `allOf` option that violates the 1-8 non-whitespace literal term bounds. */
export class InvalidSearchAllOfError extends Error {
  /**
   * @param reason - short human-readable explanation of the rejected value.
   */
  constructor(reason) {
    super(`invalid allOf: ${reason}`);
    this.reason = String(reason);
  }
}

/**
 * Validate and normalize `allOf` terms into lowercase literal substrings.
 * Checks array length before an indexed loop so huge sparse arrays cannot
 * allocate filler arrays and sparse holes are rejected as non-strings.
 * CR is stripped from terms to match `sanitize()`-stripped projected bodies.
 * @param allOf - raw `options.allOf` value.
 * @returns lowercase literal terms (length 1-8).
 */
function validateAllOf(allOf) {
  const rule = "must be an array of 1-8 strings of 1-500 characters each";
  if (!Array.isArray(allOf) || allOf.length < 1 || allOf.length > 8) throw new InvalidSearchAllOfError(rule);
  const lowered = [];
  for (let i = 0; i < allOf.length; i += 1) {
    const term = allOf[i];
    if (typeof term !== "string" || term.length < 1 || term.length > 500) throw new InvalidSearchAllOfError(rule);
    const normalized = term.replace(/\r/g, "");
    if (normalized.trim().length === 0) throw new InvalidSearchAllOfError("terms must not be empty or whitespace-only");
    lowered.push(normalized.toLowerCase());
  }
  return lowered;
}

/** Shared footer note explaining cross-line `allOf` conjunction and paging repetition. */
function allOfConjunctionNote(allOfLower, paged) {
  return `[allOf conjunction: events match pattern AND contain all ${allOfLower.length} literal allOf term(s) somewhere in their body (lines may differ); repeat the same pattern and allOf ${paged ? "(and throughSeq) on any afterSeq follow-up]" : "with afterSeq to page any remaining matches (throughSeq pins the window)]"}`;
}

/**
 * Compile one search pattern: case-insensitive, Unicode-aware, treated as a
 * regular expression (VCC `--grep` semantics) so keywords work as-is and
 * regexes work when escaped.
 * @param source - raw pattern text.
 * @returns the compiled pattern.
 * @throws InvalidSearchPatternError when empty or not compilable.
 */
export function compileSearchPattern(source) {
  const trimmed = String(source ?? "").trim();
  if (trimmed.length === 0) throw new InvalidSearchPatternError(source, "pattern is empty");
  try {
    return new RegExp(trimmed, "iu");
  } catch (error) {
    throw new InvalidSearchPatternError(source, error instanceof Error ? error.message : String(error));
  }
}

/** Project one session event to searchable text and its message (or null). */
function projectSearchBody(session, event) {
  const message = typeof session.deriveEventMessage === "function" ? session.deriveEventMessage(event) : null;
  const body = message !== null
    ? projectMessageText(message)
    : `[${event.type}]\n${JSON.stringify(event.data ?? null)}`;
  return { message, body };
}

/** Render matching lines of one event with the shared long-line windowing rule. */
function matchEventLines(lines, pattern, positionPattern, flattenLineSeparators = false) {
  const matched = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index]);
    if (match === null) continue;
    const rawClean = sanitize(lines[index]);
    // Same-length replacement keeps [chars A-B of L] offsets exact while removing U+2028/U+2029
    // line terminators that survive sanitize() and are not split by body.split("\n").
    const clean = flattenLineSeparators ? rawClean.replace(/[\u2028\u2029]/gu, " ") : rawClean;
    if (rawClean.length > SEARCH_LONG_LINE_CHARS) {
      // sanitize() only deletes characters; equal length proves rawClean === raw line
      // so the single-pass match index carries over without a second regex scan.
      const cleanIndex = rawClean.length === lines[index].length
        ? match.index
        : (positionPattern.exec(clean)?.index ?? 0);
      matched.push({ line: index + 1, text: windowLongLine(clean, cleanIndex, match[0].length), windowed: true });
    } else {
      matched.push({ line: index + 1, text: clean, windowed: false });
    }
  }
  return matched;
}

/** Render one hit block (header + up to MAX_LINES_PER_HIT matching lines + inline cap note). */
function renderHitBlock(seq, kind, matched) {
  const shown = matched.slice(0, MAX_LINES_PER_HIT);
  const more = matched.length - shown.length;
  return {
    shown,
    text: [
      `[seq ${seq}: ${kind}]`,
      ...shown.map((match) => `  ${match.line}: ${match.text}`),
      ...(more > 0 ? [`  ...(${more} more matching lines in this event)`] : [])
    ].join("\n")
  };
}

const CUT_MARK = "...(truncated from search budget)";

/**
 * Cut a block's body (never its header) so the emitted text's `estimateEntryTokens`
 * fits `budget`. Binary search is exact because `estimateEntryTokens` is
 * non-decreasing over growing prefixes. Caller guarantees `estimateEntryTokens(header)` <= budget.
 */
function cutBodyToFit(header, fullBodyText, budget) {
  const body = fullBodyText.slice(header.length);
  const compose = (end, withMark) => withMark
    ? header + body.slice(0, end) + CUT_MARK
    : header + body.slice(0, end);
  const fits = (end, withMark) => estimateEntryTokens(compose(end, withMark)) <= budget;
  const findBestEnd = (withMark, maxEnd) => {
    if (!fits(0, withMark)) return -1;
    let lo = 0;
    let hi = maxEnd;
    let best = 0;
    while (lo <= hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (fits(mid, withMark)) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return avoidSplitStart(body, best);
  };
  // Cap marked slice so marked text is strictly shorter in chars than full block too.
  const markedLimit = body.length > CUT_MARK.length + 1 ? body.length - CUT_MARK.length - 1 : 0;
  const bestMarked = findBestEnd(true, markedLimit);
  const bestPlain = findBestEnd(false, Math.max(0, body.length - 1));
  let chosen;
  if (bestMarked < 0) chosen = compose(Math.max(0, bestPlain), false);
  else if (bestPlain < 0) chosen = compose(bestMarked, true);
  else chosen = bestMarked >= bestPlain ? compose(bestMarked, true) : compose(bestPlain, false);
  if (estimateEntryTokens(chosen) > budget) return header;
  return chosen;
}

/**
 * Cursor-paged search over a fixed seq window `(afterSeq, throughSeq]`.
 *
 * Invariants (under `maxSearchHits >= 1` and budgets large enough for a header;
 * smaller degenerate budgets take the explicit no-cursor incomplete path):
 * - Candidates come only from `(afterSeq, throughSeq]`, so events appended after
 *   `throughSeq` (including the search tool's own trace rows) never extend a walk.
 * - Pages walk in ascending seq order, deduped by seq, and never emit a block
 *   partially except a lone first block that alone exceeds the whole page budget
 *   (named in an explicit body-cut note with a recall pointer). Other non-fitting
 *   blocks are deferred whole to the next page (contiguous-prefix packing).
 * - Budgeting uses `estimateEntryTokens` consistently for fit, cut, and `tokens`:
 *   every emitted hit block preserves its full `[seq N: kind]` header and every
 *   paged page satisfies `tokens <= maxRecallTokens`.
 * - Paged `kind` and body lines flatten line terminators (including U+2028/U+2029)
 *   and body lines are indented `  N: `, so `m`-anchored line-start receipt/header
 *   regexes only match real receipts and headers. Unpaged lines stay unchanged.
 */
function searchSessionPage(session, pattern, positionPattern, maxHits, maxTokens, afterSeq, throughSeq, allOfLower = []) {
  const rawEvents = sessionEvents(session);
  const hasAllOf = allOfLower.length > 0;
  let logMaxSeq = 0;
  for (const event of rawEvents) {
    if (event !== null && event !== undefined && Number.isSafeInteger(event.seq) && event.seq > logMaxSeq) logMaxSeq = event.seq;
  }
  const resolvedThrough = throughSeq !== undefined ? throughSeq : logMaxSeq;

  const bySeq = new Map();
  const seqSet = new Set();
  for (const event of rawEvents) {
    if (event === null || event === undefined || !Number.isSafeInteger(event.seq)) continue;
    if (event.seq <= afterSeq || event.seq > resolvedThrough) continue;
    seqSet.add(event.seq);
    if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
  }
  const events = [];
  for (const seq of [...seqSet].sort((a, b) => a - b)) {
    // Resolve via canonical sessionEventAt so paged (seq N) pointers match what recall restores;
    // re-check .seq === seq per sessionEventAt caller contract (like recallSession), falling back
    // to snapshot first-seen with matching .seq on snapshot-only stubs or non-conforming lookups.
    const canonical = sessionEventAt(session, seq);
    const resolved = canonical !== undefined && canonical !== null && canonical.seq === seq ? canonical : bySeq.get(seq);
    if (resolved !== undefined && resolved !== null && resolved.seq === seq) events.push(resolved);
  }

  const hits = [];
  let totalMatches = 0;
  let budget = maxTokens;
  let pageFull = false;
  let windowedShown = false;
  let cutSeq;

  for (const event of events) {
    const seq = event.seq;
    const { message, body } = projectSearchBody(session, event);
    if (hasAllOf) {
      // Must run BEFORE the pageFull branch so post-page-full totalMatches/omitted
      // and nextAfterSeq reflect joint (pattern AND allOf) matches only.
      const lowerBody = body.toLowerCase();
      if (!allOfLower.every((term) => lowerBody.includes(term))) continue;
    }
    const lines = body.split("\n");
    // Single-line kind in paged headers only so newlines in roles/event types cannot spoof line-start receipts;
    // unpaged kind stays raw below to preserve byte-identical legacy output.
    const kind = sanitize(String(message !== null ? message.role : event.type)).replace(/[\r\n\u2028\u2029]+/gu, " ").replace(/[\s]+/gu, " ");
    if (pageFull) {
      if (lines.some((line) => pattern.test(line))) totalMatches += 1;
      continue;
    }
    const matched = matchEventLines(lines, pattern, positionPattern, true);
    if (matched.length === 0) continue;
    totalMatches += 1;
    const block = renderHitBlock(seq, kind, matched);
    const blockCost = estimateEntryTokens(block.text);
    const fitsWhole = hits.length < maxHits && budget > 0 && blockCost <= budget;
    if (fitsWhole) {
      hits.push({ seq, kind, text: block.text });
      budget -= blockCost;
      if (block.shown.some((m) => m.windowed)) windowedShown = true;
      continue;
    }
    const headerEnd = block.text.indexOf("\n") + 1;
    const header = block.text.slice(0, headerEnd);
    if (hits.length === 0 && hits.length < maxHits && budget > 0 && estimateEntryTokens(header) <= budget) {
      // Lone block bigger than the whole page budget: emit header-preserving cut
      // once and name its seq so walk still advances and terminates cleanly.
      const cutText = cutBodyToFit(header, block.text, budget);
      hits.push({ seq, kind, text: cutText });
      cutSeq = seq;
      budget = 0;
      pageFull = true;
      if (block.shown.some((m) => m.windowed && cutText.includes(m.text))) windowedShown = true;
      continue;
    }
    pageFull = true;
  }

  const omitted = Math.max(0, totalMatches - hits.length);
  const lastEmittedSeq = hits.length > 0 ? hits[hits.length - 1].seq : undefined;
  const hasNextPage = omitted > 0 && lastEmittedSeq !== undefined && lastEmittedSeq > afterSeq && lastEmittedSeq <= resolvedThrough;
  const nextAfterSeq = hasNextPage ? lastEmittedSeq : undefined;
  const tokens = hits.reduce((total, hit) => total + estimateEntryTokens(hit.text), 0);
  const lines = [
    `[search "${pattern.source}": ${totalMatches} matching event(s) in seq range (${afterSeq}, ${resolvedThrough}]]`,
    ...hits.map((hit) => hit.text)
  ];
  if (cutSeq !== undefined) {
    lines.push(`[body cut by search budget on seq ${cutSeq} — restore full original via recall with type:"seq", id:"${cutSeq}"]`);
  }
  if (windowedShown) {
    lines.push('[long lines windowed around first match (chars A-B of line length, relative to that line); use recall with type:"seq", id:"<seq>" and optional query/offset to read deeper]');
  }
  if (!hasNextPage && omitted > 0) {
    lines.push(`[cannot list the next unlisted matching hit's header within current maxSearchHits/budget limits — ${omitted} matching event(s) unlisted on this page; narrow the pattern]`);
  }
  if (hasNextPage) {
    lines.push(`[search page: ${hits.length} listed, ${omitted} remaining in seq range (${afterSeq}, ${resolvedThrough}]; next afterSeq=${lastEmittedSeq}]`);
  } else if (omitted === 0) {
    lines.push(`[search page complete: 0 remaining in seq range (${afterSeq}, ${resolvedThrough}]; no next afterSeq]`);
  } else {
    lines.push(`[search page incomplete: ${omitted} remaining in seq range (${afterSeq}, ${resolvedThrough}]; no next afterSeq]`);
  }
  if (hasAllOf) lines.push(allOfConjunctionNote(allOfLower, true));

  return {
    pattern: pattern.source,
    totalMatches,
    hits,
    omitted,
    truncated: omitted > 0 || cutSeq !== undefined,
    tokens,
    throughSeq: resolvedThrough,
    ...(nextAfterSeq !== undefined ? { nextAfterSeq } : {}),
    text: lines.join("\n\n")
  };
}

/**
 * Search the durable session log for `patternSource`.
 *
 * Unpaged (no `options.afterSeq` and no `options.throughSeq`): scans the whole
 * log in log order and renders up to `maxSearchHits` hits within `maxRecallTokens`;
 * output is byte-identical to previous releases for plain-data inputs.
 *
 * Paged (either `afterSeq` or `throughSeq` given): pages matching events inside
 * the fixed window `(afterSeq, throughSeq]` (`afterSeq` defaults to 0 when only
 * `throughSeq` is passed; `throughSeq` defaults to current max log seq when
 * omitted on the first page). Because `afterSeq >= 0` implies `seq >= 1`, every
 * paged seq is accepted by `recall(type:"seq")`.
 *
 * @param session - session-shaped value exposing `snapshotEvents`/`events`.
 * @param patternSource - raw keyword or regex string.
 * @param config - `{ maxSearchHits, maxRecallTokens }`.
 * @param options - optional `{ afterSeq?: number, throughSeq?: number, allOf?: string[] }` cursor and cross-line literal conjunction options (or null). `allOf` alone does NOT trigger paged mode.
 * @returns unpaged `{ pattern, totalMatches, hits, omitted, truncated, tokens, text }`, plus `throughSeq` and optional `nextAfterSeq` in paged mode.
 * @throws InvalidSearchPatternError when `patternSource` is empty or invalid regex.
 * @throws InvalidSearchCursorError when a provided `afterSeq`/`throughSeq` is not a non-negative safe integer.
 * @throws InvalidSearchAllOfError when a provided `allOf` is not 1-8 non-whitespace strings of 1-500 chars.
 */
export function searchSession(session, patternSource, config, options) {
  const pattern = compileSearchPattern(patternSource);
  const opts = options !== null && typeof options === "object" ? options : {};
  // Read own properties once into locals (avoids prototype pollution and getter TOCTOU double-reads).
  const rawAfter = Object.hasOwn(opts, "afterSeq") ? opts.afterSeq : undefined;
  const rawThrough = Object.hasOwn(opts, "throughSeq") ? opts.throughSeq : undefined;
  const rawAllOf = Object.hasOwn(opts, "allOf") ? opts.allOf : undefined;
  const allOfLower = rawAllOf !== undefined ? validateAllOf(rawAllOf) : [];
  const hasAllOf = allOfLower.length > 0;
  const paged = rawAfter !== undefined || rawThrough !== undefined;
  if (paged) {
    if (rawAfter !== undefined && (typeof rawAfter !== "number" || !Number.isSafeInteger(rawAfter) || rawAfter < 0)) {
      throw new InvalidSearchCursorError(rawAfter, "afterSeq");
    }
    if (rawThrough !== undefined && (typeof rawThrough !== "number" || !Number.isSafeInteger(rawThrough) || rawThrough < 0)) {
      throw new InvalidSearchCursorError(rawThrough, "throughSeq");
    }
    const afterSeq = rawAfter === undefined ? 0 : rawAfter;
    return searchSessionPage(session, pattern, new RegExp(pattern.source, "iu"), config.maxSearchHits, config.maxRecallTokens, afterSeq, rawThrough, allOfLower);
  }
  const maxHits = config.maxSearchHits;
  const maxTokens = config.maxRecallTokens;
  const events = sessionEvents(session);
  const hits = [];
  let totalMatches = 0;
  let budget = maxTokens;
  let truncated = false;
  let windowedShown = false;
  const positionPattern = new RegExp(pattern.source, "iu");
  for (const event of events) {
    if (event === null || event === undefined || !Number.isInteger(event.seq)) continue;
    const seq = event.seq;
    const { message, body } = projectSearchBody(session, event);
    if (hasAllOf) {
      const lowerBody = body.toLowerCase();
      if (!allOfLower.every((term) => lowerBody.includes(term))) continue;
    }
    const matched = matchEventLines(body.split("\n"), pattern, positionPattern);
    if (matched.length === 0) continue;
    totalMatches += 1;
    if (hits.length >= maxHits || budget <= 0) {
      truncated = true;
      continue;
    }
    const kind = message !== null ? message.role : event.type;
    const { shown, text: block } = renderHitBlock(seq, kind, matched);
    const kept = truncateTokens(block, budget, "search budget");
    budget -= estimateEntryTokens(kept.text);
    if (kept.truncated) truncated = true;
    if (shown.some((match) => match.windowed)) windowedShown = true;
    hits.push({ seq, kind, text: kept.text });
  }
  const omitted = totalMatches - hits.length;
  const lines = [
    `[search "${pattern.source}": ${totalMatches} matching event(s)]`,
    ...hits.map((hit) => hit.text),
    ...(omitted > 0 ? [`[${omitted} more matching event(s) omitted — narrow the pattern or use recall]`] : []),
    ...(truncated ? ["[search budget exhausted; some hits were cut]"] : [])
  ];
  if (hits.length > 0) {
    lines.push(truncated || windowedShown
      ? '[some hit lines were windowed around their first match or cut by budget; call recall with type:"seq", id:"<seq>" and optional query:"<literal text>" or offset:<char offset> (follow [window:] next offset to page)]'
      : "[use recall with a (seq N) pointer to restore any hit's full original content]");
  }
  if (hasAllOf) lines.push(allOfConjunctionNote(allOfLower, false));
  const text = lines.join("\n\n");
  return {
    pattern: pattern.source,
    totalMatches,
    hits,
    omitted,
    truncated,
    tokens: hits.reduce((total, hit) => total + estimateEntryTokens(hit.text), 0),
    text
  };
}
