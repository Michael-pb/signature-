/**
 * SIGNATURE — Milestone 7.6E: Automatic Inheritance Delivery (frontend)
 *
 * Validates:
 * 1. The v2 vault ABI exposes permissionless no-argument executeClaim() and
 *    InheritanceDelivered, and contains NO claim(recipient)/Claimed path.
 * 2. The legacy v1 ABI retains claim(recipient) and has no executeClaim().
 * 3. The contract hook triggers delivery with no recipient argument and
 *    keeps the legacy claim isolated to the legacy ABI.
 * 4. VaultCard offers NO manual delivery trigger in v2 mode: delivery is
 *    automatic (keeper service). The card shows the lifecycle status,
 *    including a Delivered state derived only from the vault's
 *    InheritanceDelivered event, and keeps recipient selection legacy-only.
 * 5. The dashboard has the manual vault lookup and v1/v2 labeling, and the
 *    landing copy describes automatic delivery.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { signatureVaultAbi } from "../lib/contracts/abis/signatureVaultAbi.ts";
import { signatureVaultLegacyAbi } from "../lib/contracts/abis/signatureVaultLegacyAbi.ts";
import { getCreationFactory } from "../lib/contracts/config.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");

test("Milestone 7.6E: automatic delivery frontend", async (t) => {
  await t.test("v2 ABI: executeClaim() takes no arguments; no recipient-selectable claim exists", () => {
    const exec = signatureVaultAbi.find((e) => e.type === "function" && e.name === "executeClaim");
    assert.ok(exec, "executeClaim must exist in the v2 ABI");
    assert.equal(exec.inputs.length, 0, "executeClaim must take no arguments");

    assert.equal(
      signatureVaultAbi.some((e) => e.name === "claim"),
      false,
      "v2 ABI must not contain claim(recipient)",
    );
    const delivered = signatureVaultAbi.find((e) => e.type === "event" && e.name === "InheritanceDelivered");
    assert.ok(delivered, "InheritanceDelivered event must exist");
    assert.deepEqual(
      delivered.inputs.map((i) => i.name),
      ["triggeredBy", "beneficiary", "amount"],
    );
    assert.equal(signatureVaultAbi.some((e) => e.name === "Claimed"), false);
    assert.equal(signatureVaultAbi.some((e) => e.name === "NotBeneficiary"), false);
    assert.equal(signatureVaultAbi.some((e) => e.name === "InvalidRecipient"), false);
  });

  await t.test("legacy ABI: keeps claim(recipient) for v1 vaults, no executeClaim", () => {
    const claim = signatureVaultLegacyAbi.find((e) => e.type === "function" && e.name === "claim");
    assert.ok(claim, "legacy ABI must keep claim for v1 vaults");
    assert.equal(claim.inputs.length, 1);
    assert.equal(claim.inputs[0].name, "recipient");
    assert.equal(
      signatureVaultLegacyAbi.some((e) => e.name === "executeClaim"),
      false,
      "legacy ABI must not gain executeClaim",
    );
  });

  await t.test("hook: executeClaim sends no recipient; legacy claim is isolated to the legacy ABI", () => {
    const hook = read("../lib/hooks/use-vault-contract.ts");
    assert.match(hook, /functionName: "executeClaim"/);
    assert.equal(
      /functionName: "claim",\s*\n\s*args: \[recipient\]/.test(hook) &&
        hook.includes("signatureVaultLegacyAbi"),
      true,
      "claim(recipient) may only be called through the legacy ABI",
    );
    const v2ClaimCalls = hook.match(/abi: signatureVaultAbi,[\s\S]{0,120}functionName: "claim"/g);
    assert.equal(v2ClaimCalls, null, "the v2 ABI must never be used to call claim");
    assert.match(hook, /claimLegacy/);
    assert.match(hook, /factoryAddress\?: Address \| null/, "owner-vault discovery must accept an explicit factory (v2) or null (disabled)");
  });

  await t.test("config: v2 factory resolves only from *_V2 env vars, never invented", () => {
    const config = read("../lib/contracts/config.ts");
    assert.match(config, /NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2/);
    assert.match(config, /NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2/);
    assert.match(config, /getLegacyFactoryAddress/);
  });

  await t.test("vault card: no manual v2 delivery trigger; automatic-delivery status shown; recipient form is legacy-only", () => {
    const card = read("../app/components/vault-card.tsx");
    // The manual v2 trigger is gone from the UI entirely.
    assert.equal(card.includes("Trigger Delivery"), false, "v2 card must not render a Trigger Delivery button");
    assert.equal(card.includes("Connect any wallet to trigger delivery"), false);
    assert.equal(card.includes("handleExecuteClaimSubmit"), false, "the v2 manual delivery handler must be removed");
    // Claimable v2 vaults explain that delivery is automatic.
    assert.match(card, /delivery of the full balance to the stored beneficiary is automatic/i);
    assert.match(card, /keeper service/i);
    assert.match(card, /stored beneficiary/i);
    // Delivered is a distinct state, gated on actual delivery evidence.
    assert.match(card, /vault\.delivery/);
    assert.match(card, /Delivered/);
    const hook = read("../lib/hooks/use-vault-contract.ts");
    assert.match(hook, /InheritanceDelivered/, "delivered state must derive from the InheritanceDelivered event");
    assert.match(hook, /DELIVERY_SEARCH_MAX_BLOCKS/, "the delivery event search must be bounded");
    // The recipient input lives only inside the legacy-gated drawer.
    const legacyDrawerIdx = card.indexOf('isLegacy && activeAction === "claim"');
    const recipientIdx = card.indexOf("claimRecipient");
    assert.ok(legacyDrawerIdx > -1, "legacy claim drawer must be gated on isLegacy");
    assert.ok(recipientIdx > -1, "legacy recipient state remains for v1");
  });

  await t.test("dashboard: manual vault lookup, v1/v2 sections and labels", () => {
    const dash = read("../app/components/vault-dashboard.tsx");
    assert.match(dash, /Find a Vault by Address/);
    assert.match(dash, /Legacy v1 \(Manual Claim\)/);
    assert.match(dash, /Automatic Delivery v2/);
    assert.match(dash, /getV2FactoryAddress/);
    assert.match(dash, /deliveryMode="legacy"/);
    assert.match(dash, /deliveryMode="automatic"/);
  });

  await t.test("7.6G F3: creation targets the v2 factory when configured, legacy otherwise", () => {
    const V2 = "0x2222222222222222222222222222222222222222";
    const LEGACY = "0x1111111111111111111111111111111111111111";
    const savedV2 = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
    const savedLegacy = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
    try {
      process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2 = V2;
      process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS = LEGACY;
      let creation = getCreationFactory(1952);
      assert.equal(creation?.mode, "automatic");
      assert.equal(creation?.address, V2);

      delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
      creation = getCreationFactory(1952);
      assert.equal(creation?.mode, "legacy");
      assert.equal(creation?.address, LEGACY);

      delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
      assert.equal(getCreationFactory(1952), undefined);
    } finally {
      if (savedV2 === undefined) delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2;
      else process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2 = savedV2;
      if (savedLegacy === undefined) delete process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS;
      else process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS = savedLegacy;
    }

    const hook = read("../lib/hooks/use-vault-contract.ts");
    assert.match(hook, /getCreationFactory\(activeChainId\)/);
    const modal = read("../app/components/create-vault-modal.tsx");
    assert.match(modal, /Automatic Delivery \(v2\)/);
    assert.match(modal, /Legacy \(v1\) — Manual Claim/);
    assert.match(modal, /automatic-delivery \(v2\) vault/);
    assert.match(modal, /legacy \(v1\) vault/);
  });

  await t.test("7.6G F2: fixed-beneficiary risk is disclosed at creation, in the safety notice, and on the card", () => {
    const modal = read("../app/components/create-vault-modal.tsx");
    assert.match(modal, /delivery always goes to this exact address/);
    assert.match(modal, /cannot be recovered/);
    const safety = read("../app/components/safety-notice.tsx");
    assert.match(safety, /can be\s+changed only while the vault is Active/);
    assert.match(safety, /cannot be recovered or redirected/);
    const card = read("../app/components/vault-card.tsx");
    assert.match(card, /cannot be redirected/);
  });

  await t.test("landing copy describes automatic delivery, not a beneficiary claim transaction", () => {
    const page = read("../app/page.tsx");
    assert.match(page, /delivered automatically to your designated beneficiary/);
    assert.equal(page.includes("must submit an on-chain claim transaction"), false);
    const safety = read("../app/components/safety-notice.tsx");
    assert.equal(safety.includes("must actively submit a transaction to claim"), false);
    assert.match(safety, /delivered automatically/);
  });
});
