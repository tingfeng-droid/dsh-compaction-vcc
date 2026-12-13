/**
 * Version-adaptive detached-session fixture.
 *
 * Host 0.3.0 split the session layer in two: `@deepseek-ai/dsh-session` became a
 * definitions-only package (events, surface types, validators) and the concrete
 * `Session` class moved to `@deepseek-ai/dsh-session-store`, where
 * `Session.create()` is gone in favour of `Session.fromData(data, { mode })`
 * over a `SessionData` instance. Hosts up to 0.2.x export the ready-made
 * `Session.create(id, seed)` from `@deepseek-ai/dsh-session` and have no
 * session-data layer at all.
 *
 * Tests must not encode either generation, so the constructor is resolved once
 * at module load (top-level await, ESM) and `makeSession` stays SYNCHRONOUS:
 * callers keep their existing shape and every test body is unchanged.
 *
 * Both construction paths append the same trailing `session/end-seed` marker,
 * so a seed of N events yields the SAME sequence numbers on both generations
 * and every existing assertion stays valid.
 *
 * This helper is test-only. The plugin's own source never constructs a session
 * — it receives live ones from the agent — so it needs no equivalent shim.
 * @module dsh-compaction-vcc/test/helpers/session
 */

/** Host <= 0.2.x: the class and its factory both live in dsh-session. */
const sessionModule = await import("@deepseek-ai/dsh-session");

/** Candidate constructors, newest host generation first. */
const factory = await resolveFactory();

/**
 * Pick the running host's session constructor.
 * @returns a synchronous `(id, seed) => session` factory.
 */
async function resolveFactory() {
  if (typeof sessionModule.Session?.create === "function") {
    const { Session } = sessionModule;
    return (id, seed) => Session.create(id, seed);
  }
  // Host >= 0.3.0: validators stay in dsh-session, construction moved to
  // dsh-session-store over SessionData from the session-data layer.
  const [{ checkSessionLog }, { ArraySessionData }, { Session }] = await Promise.all([
    import("@deepseek-ai/dsh-session"),
    import("@deepseek-ai/dsh-session-data"),
    import("@deepseek-ai/dsh-session-store")
  ]);
  if (typeof checkSessionLog !== "function" || typeof ArraySessionData !== "function" || typeof Session?.fromData !== "function") {
    throw new Error("this host exposes no known session construction path");
  }
  return (id, seed) => {
    const log = checkSessionLog(id, undefined, seed, undefined, "snapshot");
    // Array data binds the `sessionData` service that created it. A detached
    // fixture reads no registered state, so a total stub is enough and keeps
    // the test independent of which persistence backend is mounted.
    const data = new ArraySessionData(log, {
      getState: () => undefined,
      getStates: () => ({ states: new Map(), asOfSeq: log.events.length })
    });
    return Session.fromData(data, { mode: "create" });
  };
}

/**
 * Build one detached session over a seed of events.
 * @param id - session identity.
 * @param seed - events numbered from seq 0.
 * @returns a detached `Session`-shaped value with the full log and surface.
 */
export function makeSession(id, seed) {
  return factory(id, seed);
}
