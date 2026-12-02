import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireInstanceLock,
  assertChainAllowed,
  parseTestnetEnv,
  V2_FACTORY_DEPLOYMENT_BLOCK,
  XLAYER_TESTNET_CHAIN_ID,
} from "../keeper/testnet.js";

const KEY = `0x${"11".repeat(32)}`;

describe("Testnet runner support (Milestone 9.1)", function () {
  it("allowlist: 1952 passes; 196, 31337 and others are refused", function () {
    assert.doesNotThrow(() => assertChainAllowed(XLAYER_TESTNET_CHAIN_ID));
    assert.throws(() => assertChainAllowed(196), /MAINNET/);
    assert.throws(() => assertChainAllowed(31337), /local Hardhat/);
    assert.throws(() => assertChainAllowed(1), /not allowlisted/);
  });

  it("env parsing: defaults point at the deployed V2 factory and its block", function () {
    const cfg = parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY });
    assert.equal(cfg.factory, "0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466");
    assert.equal(cfg.discoveryFromBlock, V2_FACTORY_DEPLOYMENT_BLOCK);
    assert.equal(cfg.feeSafetyMarginBps, 15_000);
    assert.equal(cfg.pollMs, 15_000);
    assert.equal(cfg.once, false);
  });

  it("env parsing: missing or malformed key is refused", function () {
    assert.throws(() => parseTestnetEnv({}), /KEEPER_PRIVATE_KEY/);
    assert.throws(() => parseTestnetEnv({ KEEPER_PRIVATE_KEY: "0x1234" }), /KEEPER_PRIVATE_KEY/);
  });

  it("env parsing: unsafe fee margins and poll intervals are refused", function () {
    assert.throws(
      () => parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY, KEEPER_FEE_MARGIN_BPS: "9000" }),
      /KEEPER_FEE_MARGIN_BPS/,
    );
    assert.throws(
      () => parseTestnetEnv({ KEEPER_PRIVATE_KEY: KEY, KEEPER_POLL_MS: "10" }),
      /KEEPER_POLL_MS/,
    );
    const ok = parseTestnetEnv({
      KEEPER_PRIVATE_KEY: KEY,
      KEEPER_FEE_MARGIN_BPS: "20000",
      KEEPER_ONCE: "1",
    });
    assert.equal(ok.feeSafetyMarginBps, 20_000);
    assert.equal(ok.once, true);
  });

  it("single-instance lock: a live holder blocks a second instance", function () {
    const path = join(mkdtempSync(join(tmpdir(), "keeper-lock-")), "k.lock");
    const lock = acquireInstanceLock(path);
    try {
      assert.throws(() => acquireInstanceLock(path), /already holds/);
    } finally {
      lock.release();
    }
    assert.equal(existsSync(path), false);
    // After release, a new instance can start.
    const again = acquireInstanceLock(path);
    again.release();
  });

  it("single-instance lock: a stale lock from a dead pid is taken over", function () {
    const path = join(mkdtempSync(join(tmpdir(), "keeper-lock-")), "k.lock");
    writeFileSync(path, "999999999\n"); // a pid that cannot be alive
    const lock = acquireInstanceLock(path);
    lock.release();
  });
});
