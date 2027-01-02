/**
 * Keyword/regex search over the durable session log types.
 * @module dsh-compaction-vcc/search
 */

/** Default cap on the number of matching events shown in one result. */
export declare const DEFAULT_MAX_SEARCH_HITS: number;
/** Default cap on shown matching lines per hit event. */
export declare const MAX_LINES_PER_HIT: number;
/** Lines longer than this many chars render a match-centered window. */
export declare const SEARCH_LONG_LINE_CHARS: number;

/** A search pattern that cannot be compiled into a regular expression. */
export declare class InvalidSearchPatternError extends Error {
    readonly source: string;
    constructor(source: unknown, reason: string);
}

/** An `afterSeq` or `throughSeq` value that is not a non-negative safe integer. */
export declare class InvalidSearchCursorError extends Error {
    readonly value: unknown;
    constructor(value: unknown, name?: string);
}

/** An `allOf` option that is not 1-8 non-whitespace strings of 1-500 chars each. */
export declare class InvalidSearchAllOfError extends Error {
    readonly reason: string;
    constructor(reason: string);
}

/** Optional cursor paging options for {@link searchSession}. */
export interface SearchOptions {
    /** Exclusive non-negative safe integer seq lower bound (defaults to 0 in paged mode). */
    afterSeq?: number;
    /** Inclusive non-negative safe integer seq upper bound for the fixed window (defaults to current log max seq). */
    throughSeq?: number;
    /**
     * Optional 1-8 literal (non-regex) substrings of 1-500 chars each (CR stripped,
     * not whitespace-only, matched by lowercase substring on the full projected
     * body). An event matches iff `pattern` matches some line AND every `allOf`
     * term occurs somewhere in its body (lines may differ). Alone, does not
     * enable cursor paging.
     */
    allOf?: string[];
}

/** One search hit: the durable seq, its kind, and the rendered matched lines. */
export interface SearchHit {
    seq: number;
    kind: string;
    text: string;
}

/** Result of one search over a session log. */
export interface SearchResult {
    /** Compiled pattern source (after trimming). */
    pattern: string;
    /** Matching events found (in paged mode: within the window `(afterSeq, throughSeq]`). */
    totalMatches: number;
    /** Rendered hits (bounded by `maxSearchHits` and the token budget). */
    hits: SearchHit[];
    /** Matching events not listed on this page (in paged mode: remaining in the window). */
    omitted: number;
    /** Whether hits were omitted or a block body was budget-cut. */
    truncated: boolean;
    /** Density-aware token total of the rendered hits. */
    tokens: number;
    /**
     * Paged mode only: the next exclusive seq cursor when unlisted matches remain
     * in the window; absent when the reply reports `no next afterSeq` (complete
     * window OR degenerate budget too small for a header — see text notes).
     */
    nextAfterSeq?: number;
    /** Paged mode only: inclusive window upper bound used for this page's window. */
    throughSeq?: number;
    /** The joined model-facing text. */
    text: string;
}

/** Session-shaped input exposing snapshotEvents() (accepted by searchSession overloads). */
export interface SnapshotSearchableSession {
    snapshotEvents(): readonly { seq: number; type: string; data: unknown }[];
    eventAt?(seq: number): { seq: number; type: string; data: unknown } | undefined;
    deriveEventMessage?(event: unknown): { role: string; content: readonly unknown[] } | null;
}

/** Session-shaped value search reads from. */
export interface SearchableSession {
    events: readonly { seq: number; type: string; data: unknown }[];
    deriveEventMessage?(event: unknown): { role: string; content: readonly unknown[] } | null;
}

/** Compile one search pattern (case-insensitive, Unicode-aware regex). */
export declare function compileSearchPattern(source: unknown): RegExp;

export type SearchSessionInput = SearchableSession | SnapshotSearchableSession;

/**
 * Search the durable log. Without `options` cursor fields, output is identical
 * to previous releases for plain-data inputs. With `afterSeq` and/or `throughSeq`, pages
 * matching events inside the fixed window `(afterSeq, throughSeq]` in ascending seq order.
 */
export declare function searchSession(session: SearchSessionInput, patternSource: string, config: { maxRecallTokens: number; maxSearchHits: number }, options?: SearchOptions | null): SearchResult;
