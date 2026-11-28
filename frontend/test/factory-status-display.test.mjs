/**
 * SIGNATURE — Factory status display (post-V2 correction)
 *
 * The homepage previously showed a single "Factory Configuration Status"
 * taken from the deprecated FACTORY_ADDRESS constant, which only ever
 * reflects the legacy v1 factory — misleading once a v2 factory exists.
 * This test protects the correction:
 * 1. app/page.tsx resolves the legacy and v2 factories separately via
 *    getLegacyFactoryAddress / getV2FactoryAddress and labels each.
 * 2. The deprecated FACTORY_ADDRESS constant is no longer used there.
 * 3. Each factory shows "Not configured" independently when unset.
 * 4. The two resolvers themselves resolve independently per generation.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { getLegacyFactoryAddress, getV2FactoryAddress } from "../lib/contracts/config.ts";

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, "../app/page.tsx"), "utf8");

const LEGACY = "0x848711E2741A3bdBaCd03b8E5b759eD82494b404";
const V2 = "0x9C8BEF449b5a3963D7B823f17f96698BE9DCc466";

test("homepage factory status display", async (t) => {
  await t.test("page resolves both factories via the per-generation resolvers", () => {
    assert.match(page, /getLegacyFactoryAddress\(xLayerTestnet\.id\)/);
    assert.match(page, /getV2FactoryAddress\(xLayerTestnet\.id\)/);
  });

  await t.test("page no longer uses the deprecated single FACTORY_ADDRESS constant", () => {
    assert.doesNotMatch(page, /FACTORY_ADDRESS/);
    assert.doesNotMatch(page, /Factory Configuration Status/);
  });

  await t.test("each factory is labeled by generation and delivery mode", () => {
    assert.match(page, /Legacy V1 Factory \(Manual Claim\)/);
    assert.match(page, /Automatic-Delivery V2 Factory/);
  });

  await t.test("each factory falls back to 'Not configured' independently", () => {
    assert.match(page, /legacyFactoryAddress \? shortenAddress\(legacyFactoryAddress\) : "Not configured"/);
    assert.match(page, /v2FactoryAddress \? shortenAddress\(v2FactoryAddress\) : "Not configured"/);
  });

  await t.test("resolvers resolve independently: one unset does not hide the other", () => {
    const savedLegacy = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
    const savedV2 = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
    try {
      process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS = LEGACY;
      process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2 = V2;
      assert.equal(getLegacyFactoryAddress(1952), LEGACY);
      assert.equal(getV2FactoryAddress(1952), V2);

      delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
      assert.equal(getLegacyFactoryAddress(1952), LEGACY);
      assert.equal(getV2FactoryAddress(1952), undefined);

      process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2 = V2;
      delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
      assert.equal(getLegacyFactoryAddress(1952), undefined);
      assert.equal(getV2FactoryAddress(1952), V2);
    } finally {
      if (savedLegacy === undefined) delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
      else process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS = savedLegacy;
      if (savedV2 === undefined) delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
      else process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2 = savedV2;
    }
  });
});
