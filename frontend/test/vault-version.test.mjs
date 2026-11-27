/**
 * SIGNATURE — Milestone 7.6G Finding 7: v1/v2 lookup version probe.
 *
 * The pure classifier maps an executeClaim() simulation outcome to a
 * version guess:
 * - success or a decoded vault error  -> v2 (the function exists)
 * - revert with no return data         -> v1 (the function is absent)
 * - anything else                      -> unknown (UI keeps the user's mode)
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { classifyVaultVersionProbe } from "../lib/contracts/vault-version.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");

test("Milestone 7.6G: vault version probe classifier", async (t) => {
  await t.test("successful simulation means v2", () => {
    assert.equal(classifyVaultVersionProbe({ kind: "success" }), "v2");
  });

  await t.test("a decoded vault error means v2 (function exists, call reverted)", () => {
    assert.equal(classifyVaultVersionProbe({ kind: "revert", errorName: "NotClaimable" }), "v2");
    assert.equal(classifyVaultVersionProbe({ kind: "revert", errorName: "EmptyVault" }), "v2");
    assert.equal(classifyVaultVersionProbe({ kind: "revert", errorName: "TransferFailed" }), "v2");
  });

  await t.test("an undecoded revert is unknown, never guessed", () => {
    assert.equal(classifyVaultVersionProbe({ kind: "revert" }), "unknown");
    assert.equal(classifyVaultVersionProbe({ kind: "revert", errorName: "" }), "unknown");
  });

  await t.test("a revert with no return data means v1 (function absent)", () => {
    assert.equal(classifyVaultVersionProbe({ kind: "noData" }), "v1");
  });

  await t.test("RPC/transport errors are unknown", () => {
    assert.equal(classifyVaultVersionProbe({ kind: "error" }), "unknown");
  });

  await t.test("dashboard wires the probe into the lookup with a switch suggestion", () => {
    const dash = read("../app/components/vault-dashboard.tsx");
    assert.match(dash, /probeVaultVersion/);
    assert.match(dash, /looks like a/);
    assert.match(dash, /lookupModeMismatch/);
    // The probe must never auto-switch the user's selected mode.
    assert.equal(dash.includes("setLookupMode(detectedLookupMode)") && dash.includes("onClick"), true);
  });
});
