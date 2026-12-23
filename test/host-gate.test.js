/**
 * Release gates for the 0.4.0-alpha.1 adaptation manifest and public contract.
 *
 * These assertions read the checkout, never a live profile. They pin:
 *   - the release version and widened host range;
 *   - consistency of every `@deepseek-ai/dsh-*` peer range with engines.dsh;
 *   - the unchanged cordis peer and development pins;
 *   - retention of the 2.0.0 split license (MIT + MITNA-1.0);
 *   - both READMEs advertising the new listener and not repeating/mislabeling the
 *     2.0.0 history row;
 *   - the source registering only the new event name.
 * @module dsh-compaction-vcc/test/host-gate
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...segments) => readFileSync(path.join(ROOT, ...segments), "utf8");
const manifest = JSON.parse(read("package.json"));

const HOST_RANGE = ">=0.2.2-rc.1 <0.5.0-0";
const DSH_PEERS = [
  "@deepseek-ai/dsh-agent",
  "@deepseek-ai/dsh-commands",
  "@deepseek-ai/dsh-compaction",
  "@deepseek-ai/dsh-compaction-tool-result-pruner",
  "@deepseek-ai/dsh-llm",
  "@deepseek-ai/dsh-session",
  "@deepseek-ai/dsh-settings",
  "@deepseek-ai/dsh-token-meter",
  "@deepseek-ai/dsh-tools"
];
const READMES = [
  { file: "README.md", current: "✅ current", available: "✅ available", licenseUnchanged: "license unchanged", flag: false },
  { file: "README.zh-CN.md", current: "✅ 当前", available: "✅ 可用", licenseUnchanged: "许可不变", flag: true }
];

/** History rows for one bold version cell, in file order. */
function historyRows(text, version) {
  return text.split(/\r?\n/).filter((line) => line.startsWith(`| **${version}** |`));
}

/** Extract the trimmed status cell from one history row. */
function statusCell(row) {
  return row.split("|")[2].trim();
}

test("manifest carries the 2.0.1 package identity and ESM entry", () => {
  assert.equal(manifest.name, "dsh-compaction-vcc");
  assert.equal(manifest.version, "2.0.1");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.main, "src/index.js");
});

test("engines.dsh widens the upper bound to <0.5.0-0 and keeps the lower bound", () => {
  assert.equal(manifest.engines.dsh, HOST_RANGE);
  assert.equal(manifest.engines.dsh, ">=0.2.2-rc.1 <0.5.0-0");
  assert.equal(manifest.engines.node, ">=18");
});

test("all nine dsh peer ranges match engines.dsh", () => {
  const peers = manifest.peerDependencies;
  const dshPeers = Object.keys(peers).filter((name) => name.startsWith("@deepseek-ai/dsh-")).sort();
  assert.deepEqual(dshPeers, [...DSH_PEERS].sort());
  assert.equal(dshPeers.length, 9);
  for (const name of DSH_PEERS) {
    assert.equal(peers[name], manifest.engines.dsh, `${name} must use the same host range as engines.dsh`);
  }
});

test("cordis peer and optional-peer markers are unchanged", () => {
  assert.equal(manifest.peerDependencies["@deepseek-ai/cordis"], "^4.0.1");
  assert.deepEqual(Object.keys(manifest.peerDependenciesMeta).sort(), [
    "@deepseek-ai/dsh-commands",
    "@deepseek-ai/dsh-compaction-tool-result-pruner",
    "@deepseek-ai/dsh-tools"
  ]);
  for (const name of Object.keys(manifest.peerDependenciesMeta)) {
    assert.equal(manifest.peerDependenciesMeta[name].optional, true, `${name} must stay optional`);
  }
});

test("development pins remain untouched", () => {
  assert.deepEqual(manifest.devDependencies, {
    "@deepseek-ai/cordis": "4.1.0",
    "@deepseek-ai/dsh-agent": "0.2.2-rc.1",
    "@deepseek-ai/dsh-commands": "0.2.2-rc.1",
    "@deepseek-ai/dsh-compaction": "0.2.2-rc.1",
    "@deepseek-ai/dsh-compaction-tool-result-pruner": "0.2.2-rc.1",
    "@deepseek-ai/dsh-llm": "0.2.2-rc.1",
    "@deepseek-ai/dsh-session": "0.2.2-rc.1",
    "@deepseek-ai/dsh-settings": "0.2.2-rc.1",
    "@deepseek-ai/dsh-token-meter": "0.2.2-rc.1",
    "@deepseek-ai/dsh-tools": "0.2.2-rc.1",
    "@deepseek-ai/dsh-util-values": "0.2.2-rc.1",
    "@deepseek-ai/schemastery": "3.19.0"
  });
});

test("manifest license field and split license text are retained from 2.0.0", () => {
  assert.equal(manifest.license, "SEE LICENSE IN LICENSE");
  const license = read("LICENSE");
  assert.match(license, /split license \(since 2\.0\.0\)/);
  assert.match(license, /PART 1 — UPSTREAM WORK AND THIRD-PARTY CONTRIBUTIONS: MIT LICENSE/);
  assert.match(license, /PART 2 — THIS FORK'S ADDITIONS AND MODIFICATIONS: MITNA-1\.0/);
  assert.match(license, /MITNA-1\.0 \(MIT \+ NO ANTHROPIC License\)/);
  assert.match(license, /SPDX-License-Identifier: LicenseRef-MITNA-1\.0/);
  assert.ok(license.includes("MIT License"), "upstream MIT text must remain");
  assert.ok(license.includes("NO ANTHROPIC"), "fork exclusion text must remain");
});

for (const readme of READMES) {
  test(`${readme.file}: auto row advertises agent/request-finish`, () => {
    const text = read(readme.file);
    const rows = text.split(/\r?\n/).filter((line) => line.startsWith("| `auto` | `true` |"));
    assert.equal(rows.length, 1, "exactly one auto configuration row");
    assert.ok(rows[0].includes("agent/request-finish"), "auto row must name the 0.4 event");
    assert.ok(rows[0].includes("agent/pre-step"), "pressure listener stays documented");
    assert.ok(!rows[0].includes("agent/request-error"), "auto row must not name the removed event");
  });

  test(`${readme.file}: 2.0.1 is current and 2.0.0 stays available as one row`, () => {
    const text = read(readme.file);
    const rows201 = historyRows(text, "2.0.1");
    assert.equal(rows201.length, 1, "one 2.0.1 history row");
    assert.equal(statusCell(rows201[0]), readme.current);
    for (const expected of ["0.4.0-alpha.1", "2.0.0", readme.licenseUnchanged, "agent/request-finish", "<0.5.0-0", "<0.4.0-0"]) {
      assert.ok(rows201[0].includes(expected), `2.0.1 row should state ${JSON.stringify(expected)}`);
    }
    assert.ok(rows201[0].includes("agent/request-error"), "2.0.1 row should name the removed listener it replaces");
    const rows200 = historyRows(text, "2.0.0");
    assert.equal(rows200.length, 1, "one 2.0.0 history row");
    assert.equal(statusCell(rows200[0]), readme.available);
    assert.ok(!/superseded|deprecated|取代|弃用/i.test(statusCell(rows200[0])), "2.0.0 must not be marked superseded or deprecated");
    const any200 = text.split(/\r?\n/).filter((line) => /^\|\s*(?:\*\*)?2\.0\.0(?:\*\*)?\s*\|/.test(line));
    assert.equal(any200.length, 1, "version table must contain exactly one 2.0.0 row");
    assert.ok(rows200[0].includes(readme.flag ? "只换许可的版本" : "License change release"));
    // Older statuses are left as they were.
    const rows102 = historyRows(text, "1.0.2");
    assert.equal(rows102.length, 1);
    assert.equal(statusCell(rows102[0]), readme.flag ? "被 2.0.0 取代" : "superseded by 2.0.0");
  });
}

test("src/index.js registers the new event name and contains no removed event name", () => {
  const source = read("src", "index.js");
  const registrations = source.match(/ctx\.on\("agent\/request-finish"/g) ?? [];
  assert.equal(registrations.length, 1, "exactly one request-finish listener registration");
  assert.ok(!source.includes("agent/request-error"), "removed event name must be absent from source");
});
