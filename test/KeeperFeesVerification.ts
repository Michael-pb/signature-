import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeAbiParameters,
  toEventSelector,
  type Address,
  type Hash,
  type PublicClient,
  type WalletClient,
} from "viem";
import {
  Keeper,
  combineFeeEstimate,
  keeperVaultAbi,
  verifyDeliveryFromReceipt,
  type FeeEstimate,
} from "../keeper/keeper.js";

const VAULT = "0x1000000000000000000000000000000000000001" as Address;
const KEEPER_ADDR = "0x2000000000000000000000000000000000000002" as Address;
const BEN = "0x3000000000000000000000000000000000000003" as Address;
const AMOUNT = 10n ** 16n; // 0.01
const TX_HASH = `0x${"ab".repeat(32)}` as Hash;

function deliveryLog(triggeredBy: Address, beneficiary: Address, amount: bigint) {
  const pad = (a: Address) => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as `0x${string}`;
  return {
    address: VAULT,
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
    topics: [
      toEventSelector("InheritanceDelivered(address,address,uint256)"),
      pad(triggeredBy),
      pad(beneficiary),
    ] as `0x${string}`[],
  };
}

interface FakeOptions {
  keeperBalance: bigint;
  fee: FeeEstimate;
  eventAmount?: bigint;
  eventTrigger?: Address;
}

function makeFakeKeeper(opts: FakeOptions) {
  const state = {
    vaultBalance: AMOUNT,
    benBalance: 0n,
    writes: 0,
    chainId: 1952,
  };
  const event = deliveryLog(opts.eventTrigger ?? KEEPER_ADDR, BEN, opts.eventAmount ?? AMOUNT);
  const publicClient = {
    getChainId: async () => state.chainId,
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "status" ? 2 : BEN,
    getBalance: async ({ address }: { address: Address }) => {
      if (address === VAULT) return state.vaultBalance;
      if (address === BEN) return state.benBalance;
      return opts.keeperBalance;
    },
    simulateContract: async () => ({ request: {} }),
    getTransactionCount: async () => 0,
    waitForTransactionReceipt: async () => {
      // The delivery "mines": funds move, then the receipt is returned.
      state.vaultBalance = 0n;
      state.benBalance += opts.eventAmount ?? AMOUNT;
      return { status: "success", logs: [event] };
    },
    getLogs: async () => [],
  };
  const walletClient = {
    account: { address: KEEPER_ADDR },
    writeContract: async () => {
      state.writes += 1;
      return TX_HASH;
    },
  };
  const statePath = join(mkdtempSync(join(tmpdir(), "keeper-fake-")), "state.json");
  const keeper = new Keeper({
    publicClient: publicClient as unknown as PublicClient,
    walletClient: walletClient as unknown as WalletClient,
    vaults: [VAULT],
    statePath,
    expectedChainId: 1952,
    logger: () => {},
    feeEstimator: async () => opts.fee,
  });
  return { keeper, state };
}

const CHEAP_FEE: FeeEstimate = { gasEstimate: 80_000n, l2CostWei: 10n ** 12n, l1FeeWei: 10n ** 11n, l1Known: true };

describe("Keeper fees & delivery verification (Milestone 9.1, mocked chain)", function () {
  it("combineFeeEstimate applies the margin to L2 + L1", function () {
    assert.equal(combineFeeEstimate(100n, 50n, 15_000), 225n);
    assert.equal(combineFeeEstimate(100n, 0n, 10_000), 100n);
  });

  it("verifyDeliveryFromReceipt accepts the exact event and rejects mismatches", function () {
    const good = { logs: [deliveryLog(KEEPER_ADDR, BEN, AMOUNT)] };
    assert.equal(
      verifyDeliveryFromReceipt(good, { vault: VAULT, triggeredBy: KEEPER_ADDR, beneficiary: BEN, amount: AMOUNT }).verified,
      true,
    );
    const wrongTrigger = { logs: [deliveryLog(BEN, BEN, AMOUNT)] };
    assert.equal(
      verifyDeliveryFromReceipt(wrongTrigger, { vault: VAULT, triggeredBy: KEEPER_ADDR }).verified,
      false,
    );
    assert.equal(
      verifyDeliveryFromReceipt({ logs: [] }, { vault: VAULT, triggeredBy: KEEPER_ADDR }).verified,
      false,
    );
  });

  it("delivers and marks delivered only after event + delta verification", async function () {
    const { keeper, state } = makeFakeKeeper({ keeperBalance: 10n ** 18n, fee: CHEAP_FEE });
    await keeper.tick();
    assert.equal(state.writes, 1);
    const st = keeper.getState(VAULT);
    assert.equal(st?.phase, "delivered");
    assert.equal(st?.deliveredAmount, AMOUNT.toString());
  });

  it("does NOT mark delivered when the receipt event amount is wrong", async function () {
    const { keeper } = makeFakeKeeper({
      keeperBalance: 10n ** 18n,
      fee: CHEAP_FEE,
      eventAmount: AMOUNT - 1n,
    });
    await keeper.tick();
    const st = keeper.getState(VAULT);
    assert.notEqual(st?.phase, "delivered");
    assert.match(st?.lastError ?? "", /VERIFICATION_FAILED/);
  });

  it("insufficient funds: no submission, alert-once, backoff set", async function () {
    const expensive: FeeEstimate = {
      gasEstimate: 80_000n,
      l2CostWei: 10n * 10n ** 18n,
      l1FeeWei: 10n ** 18n,
      l1Known: true,
    };
    const { keeper, state } = makeFakeKeeper({ keeperBalance: 2n * 10n ** 17n, fee: expensive });
    await keeper.tick();
    await keeper.tick();
    assert.equal(state.writes, 0);
    const st = keeper.getState(VAULT);
    assert.equal(st?.lastError, "INSUFFICIENT_KEEPER_FUNDS");
    assert.ok(st?.nextRetryAt && st.nextRetryAt > Date.now());
    const alerts = keeper.entries.filter(
      (e) => e.level === "alert" && e.message.includes("INSUFFICIENT_KEEPER_FUNDS"),
    );
    assert.equal(alerts.length, 1);
  });

  it("low balance (sufficient but below the warning multiplier) warns and still delivers", async function () {
    // required = 0.01 * 1.5 = 0.015 OKB; warn threshold = 5x = 0.075; balance 0.05.
    const fee: FeeEstimate = { gasEstimate: 80_000n, l2CostWei: 10n ** 16n, l1FeeWei: 0n, l1Known: true };
    const { keeper } = makeFakeKeeper({ keeperBalance: 5n * 10n ** 16n, fee });
    await keeper.tick();
    const warns = keeper.entries.filter((e) => e.message.includes("LOW_KEEPER_BALANCE"));
    assert.equal(warns.length, 1);
    assert.equal(keeper.getState(VAULT)?.phase, "delivered");
  });

  it("periodic chain re-verification catches a mid-run network switch", async function () {
    const statePath = join(mkdtempSync(join(tmpdir(), "keeper-chain-")), "state.json");
    let chainId = 1952;
    const publicClient = { getChainId: async () => chainId };
    const walletClient = { account: { address: KEEPER_ADDR } };
    const keeper = new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults: [],
      statePath,
      expectedChainId: 1952,
      chainRecheckMs: 0, // re-verify every tick
      logger: () => {},
    });
    await keeper.tick();
    chainId = 999;
    await assert.rejects(() => keeper.tick(), /chain guard/);
  });
});
