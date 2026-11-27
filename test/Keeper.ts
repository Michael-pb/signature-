import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { network } from "hardhat";
import type { Address, Hash, PublicClient, WalletClient } from "viem";
import { Keeper } from "../keeper/keeper.js";

const ONE = 10n ** 18n;
const Status = { Active: 0, Grace: 1, Claimable: 2 } as const;

describe("Keeper (Milestone 7.6D drills)", async function () {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();

  function statePath(): string {
    return join(mkdtempSync(join(tmpdir(), "keeper-drill-")), "state.json");
  }

  async function wallets() {
    const all = await viem.getWalletClients();
    return {
      owner: all[0]!,
      beneficiary: all[1]!,
      stranger: all[2]!,
      keeperWallet: all[7]!,
      drainTarget: all[8]!,
      spareKeeper: all[9]!,
    };
  }

  async function setupVault(beneficiaryAddr: Address, value: bigint = ONE) {
    const { owner } = await wallets();
    const factory = await viem.deployContract("SignatureVaultFactory");
    await factory.write.createVault([beneficiaryAddr, 600n, 300n], {
      account: owner.account,
      value,
    });
    const [vaultAddr] = await factory.read.getVaults([owner.account!.address]);
    const vault = await viem.getContractAt("SignatureVault", vaultAddr!);
    return { factory, vault, vaultAddr: vaultAddr! };
  }

  function makeKeeper(
    walletClient: (typeof viem extends never ? never : unknown) & object,
    vaults: Address[],
    path: string,
    extra: { retryDelayMs?: number; now?: () => number; expectedChainId?: number } = {},
  ) {
    return new Keeper({
      publicClient: publicClient as unknown as PublicClient,
      walletClient: walletClient as unknown as WalletClient,
      vaults,
      statePath: path,
      expectedChainId: extra.expectedChainId ?? 31337,
      logger: () => {},
      ...(extra.retryDelayMs !== undefined ? { retryDelayMs: extra.retryDelayMs } : {}),
      ...(extra.now !== undefined ? { now: extra.now } : {}),
    });
  }

  async function statusOf(vault: { read: { status: () => Promise<unknown> } }) {
    return Number(await vault.read.status());
  }

  async function txCount(address: Address) {
    return publicClient.getTransactionCount({ address });
  }

  it("drill 1: normal lifecycle — keeper delivers the full balance to the beneficiary, who pays no gas", async function () {
    const { owner, beneficiary, keeperWallet } = await wallets();
    const { vault, vaultAddr } = await setupVault(beneficiary.account!.address);
    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath());

    // The keeper is unprivileged: it is neither owner nor beneficiary.
    assert.notEqual(keeper.keeperAddress.toLowerCase(), owner.account!.address.toLowerCase());
    assert.notEqual(keeper.keeperAddress.toLowerCase(), beneficiary.account!.address.toLowerCase());

    await keeper.tick(); // Active
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);

    await networkHelpers.time.increase(601);
    assert.equal(await statusOf(vault), Status.Grace);
    await keeper.tick(); // Grace — still no delivery
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);

    await networkHelpers.time.increase(301);
    assert.equal(await statusOf(vault), Status.Claimable);

    const beneficiaryBefore = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    await keeper.tick(); // Claimable — deliver

    assert.equal(await publicClient.getBalance({ address: vaultAddr }), 0n);
    const beneficiaryAfter = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    // Exact amount: the beneficiary sent no transaction and paid no gas.
    assert.equal(beneficiaryAfter - beneficiaryBefore, ONE);
    assert.equal(keeper.getState(vaultAddr)?.phase, "delivered");
  });

  it("drill 2: keeper acting too early submits nothing", async function () {
    const { beneficiary, keeperWallet } = await wallets();
    const { vault, vaultAddr } = await setupVault(beneficiary.account!.address);
    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath());

    const nonceBefore = await txCount(keeper.keeperAddress);
    await keeper.tick(); // Active
    await networkHelpers.time.increase(601); // Grace
    await keeper.tick();
    await keeper.tick();

    assert.equal(await txCount(keeper.keeperAddress), nonceBefore);
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
    assert.equal(await statusOf(vault), Status.Grace);
  });

  it("drill 3: owner check-in during Grace — keeper re-reads state and does not deliver", async function () {
    const { owner, beneficiary, keeperWallet } = await wallets();
    const { vault, vaultAddr } = await setupVault(beneficiary.account!.address);
    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath());

    await networkHelpers.time.increase(601); // Grace
    await keeper.tick();

    await vault.write.checkIn({ account: owner.account }); // back to Active
    assert.equal(await statusOf(vault), Status.Active);

    // Advance beyond the ORIGINAL grace deadline; the new deadline rules.
    await networkHelpers.time.increase(500);
    const nonceBefore = await txCount(keeper.keeperAddress);
    await keeper.tick();

    assert.equal(await statusOf(vault), Status.Active);
    assert.equal(await txCount(keeper.keeperAddress), nonceBefore);
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
  });

  it("drill 4: keeper offline — manual permissionless fallback works", async function () {
    const { beneficiary, stranger } = await wallets();
    const { vault, vaultAddr } = await setupVault(beneficiary.account!.address);
    // No keeper is ever constructed or run for this vault.
    await networkHelpers.time.increase(901);
    assert.equal(await statusOf(vault), Status.Claimable);

    const before = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    await vault.write.executeClaim({ account: stranger.account });
    const after = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    assert.equal(after - before, ONE);
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), 0n);
  });

  it("drill 5: beneficiary rejects OKB — delivery fails safely, funds remain, retry is backed off not endless", async function () {
    const { keeperWallet } = await wallets();
    const rejecting = await viem.deployContract("NonPayableActor");
    const { vault, vaultAddr } = await setupVault(rejecting.address);
    await networkHelpers.time.increase(901);
    assert.equal(await statusOf(vault), Status.Claimable);

    let fakeNow = 1_000_000;
    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath(), {
      retryDelayMs: 60_000,
      now: () => fakeNow,
    });

    const nonceBefore = await txCount(keeper.keeperAddress);
    await keeper.tick();
    let st = keeper.getState(vaultAddr);
    assert.equal(st?.attempts, 1);
    assert.ok(st?.lastError, "failure must be recorded");
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
    // Nothing was submitted on-chain: the failure was caught pre-submission.
    assert.equal(await txCount(keeper.keeperAddress), nonceBefore);

    await keeper.tick(); // still inside the backoff window
    st = keeper.getState(vaultAddr);
    assert.equal(st?.attempts, 1, "no hot-loop retry during backoff");

    fakeNow += 60_001; // backoff elapses — a retry is allowed (and fails safely again)
    await keeper.tick();
    st = keeper.getState(vaultAddr);
    assert.equal(st?.attempts, 2);
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
    assert.equal(await statusOf(vault), Status.Claimable);
  });

  it("drill 6: duplicate trigger and empty vault — no endless attempts", async function () {
    const { beneficiary, keeperWallet } = await wallets();
    const { vault, vaultAddr } = await setupVault(beneficiary.account!.address);
    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath());

    await networkHelpers.time.increase(901);
    await keeper.tick();
    assert.equal(keeper.getState(vaultAddr)?.phase, "delivered");

    const nonceAfterDelivery = await txCount(keeper.keeperAddress);
    await keeper.tick();
    await keeper.tick();
    assert.equal(await txCount(keeper.keeperAddress), nonceAfterDelivery);

    // A never-funded vault that becomes Claimable is marked empty, not retried.
    const empty = await setupVault(beneficiary.account!.address, 0n);
    const keeper2 = makeKeeper(keeperWallet, [empty.vaultAddr], statePath());
    await networkHelpers.time.increase(901);
    await keeper2.tick();
    assert.equal(keeper2.getState(empty.vaultAddr)?.phase, "empty");
    const nonceBefore = await txCount(keeper.keeperAddress);
    await keeper2.tick();
    assert.equal(await txCount(keeper.keeperAddress), nonceBefore);
  });

  it("drill 7: restart after submission — reconciles instead of duplicating, and recovers from a dropped tx", async function () {
    const { beneficiary, keeperWallet } = await wallets();

    // (a) A delivery was submitted (and mined) just before the "crash".
    const a = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);
    const hash = await a.vault.write.executeClaim({ account: keeperWallet.account });
    const pathA = statePath();
    writeFileSync(
      pathA,
      JSON.stringify({
        version: 1,
        vaults: {
          [a.vaultAddr.toLowerCase()]: {
            phase: "submitted",
            txHash: hash,
            attempts: 1,
            updatedAt: Date.now(),
          },
        },
      }),
    );
    const keeperA = makeKeeper(keeperWallet, [a.vaultAddr], pathA);
    const nonceBeforeA = await txCount(keeperA.keeperAddress);
    await keeperA.tick();
    assert.equal(keeperA.getState(a.vaultAddr)?.phase, "delivered");
    assert.equal(await txCount(keeperA.keeperAddress), nonceBeforeA, "no duplicate submission");

    // (b) The recorded submission never reached the chain (dropped).
    const b = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);
    const pathB = statePath();
    writeFileSync(
      pathB,
      JSON.stringify({
        version: 1,
        vaults: {
          [b.vaultAddr.toLowerCase()]: {
            phase: "submitted",
            txHash: ("0x" + "de".repeat(32)) as Hash,
            attempts: 1,
            updatedAt: Date.now(),
          },
        },
      }),
    );
    const keeperB = makeKeeper(keeperWallet, [b.vaultAddr], pathB);
    // 7.6G Finding 4: one invisible observation is not enough to conclude
    // the tx was dropped — the submission must survive the first tick.
    await keeperB.tick();
    assert.equal(keeperB.getState(b.vaultAddr)?.phase, "submitted");
    await keeperB.tick(); // second consecutive unknown observation clears it
    assert.equal(keeperB.getState(b.vaultAddr)?.phase, "watching");
    const before = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    await keeperB.tick(); // re-evaluates and delivers normally
    assert.equal(keeperB.getState(b.vaultAddr)?.phase, "delivered");
    const afterBal = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    assert.equal(afterBal - before, ONE);
  });

  it("drill 8: unfunded keeper — clear alert, no submission, vault untouched", async function () {
    const { beneficiary, spareKeeper, drainTarget } = await wallets();
    const { vaultAddr } = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);

    // Drain the spare keeper wallet to (near) zero.
    const balance = await publicClient.getBalance({
      address: spareKeeper.account!.address,
    });
    const gasPrice = await publicClient.getGasPrice();
    await spareKeeper.sendTransaction({
      to: drainTarget.account!.address,
      value: balance - 21_000n * gasPrice,
      gas: 21_000n,
      gasPrice,
    });
    const drained = await publicClient.getBalance({
      address: spareKeeper.account!.address,
    });
    assert.ok(drained < 1_000_000_000_000_000n, "keeper should be nearly empty");

    const keeper = makeKeeper(spareKeeper, [vaultAddr], statePath());
    const nonceBefore = await txCount(keeper.keeperAddress);
    await keeper.tick();

    assert.equal(await txCount(keeper.keeperAddress), nonceBefore, "no submission attempted");
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
    const st = keeper.getState(vaultAddr);
    assert.equal(st?.lastError, "INSUFFICIENT_KEEPER_FUNDS");
    assert.ok(
      keeper.entries.some((e) => e.level === "alert" && e.message.includes("INSUFFICIENT_KEEPER_FUNDS")),
      "an alert log line must be emitted",
    );
  });

  it("drill 9: restart with a PENDING submission — waits, never resubmits (7.6G F4)", async function () {
    const { beneficiary, keeperWallet } = await wallets();
    const { vaultAddr } = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);

    const pendingHash = ("0x" + "ab".repeat(32)) as Hash;
    const path = statePath();
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        vaults: {
          [vaultAddr.toLowerCase()]: {
            phase: "submitted",
            txHash: pendingHash,
            attempts: 1,
            updatedAt: Date.now(),
          },
        },
      }),
    );

    // Stub node view: chain is correct, the tx exists but has no receipt
    // yet (still pending), and any submission attempt is a test failure.
    const stubPublic = {
      getChainId: async () => 31337,
      getTransactionReceipt: async () => {
        throw new Error("Transaction receipt not found");
      },
      getTransaction: async () => ({ hash: pendingHash }),
      readContract: async () => 2,
      getBalance: async () => ONE,
    };
    const stubWallet = {
      account: keeperWallet.account,
      writeContract: async () => {
        throw new Error("writeContract must not be called for a pending submission");
      },
    };
    const keeper = new Keeper({
      publicClient: stubPublic as unknown as PublicClient,
      walletClient: stubWallet as unknown as WalletClient,
      vaults: [vaultAddr],
      statePath: path,
      expectedChainId: 31337,
      logger: () => {},
    });

    await keeper.tick();
    await keeper.tick();
    const st = keeper.getState(vaultAddr);
    assert.equal(st?.phase, "submitted", "pending submission must be preserved");
    assert.equal(st?.txHash, pendingHash);
    assert.equal(st?.attempts, 1, "no new attempt may be recorded");
  });

  it("drill 10: corrupt state file — keeper starts fresh with an alert and still works (7.6G F4)", async function () {
    const { beneficiary, keeperWallet } = await wallets();
    const { vaultAddr } = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);

    const path = statePath();
    writeFileSync(path, "{ this is not valid json");
    const keeper = makeKeeper(keeperWallet, [vaultAddr], path);
    assert.ok(
      keeper.entries.some((e) => e.level === "alert" && e.message.includes("unreadable")),
      "corrupt state must raise an alert entry",
    );
    const before = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    await keeper.tick();
    assert.equal(keeper.getState(vaultAddr)?.phase, "delivered");
    const afterBal = await publicClient.getBalance({
      address: beneficiary.account!.address,
    });
    assert.equal(afterBal - before, ONE);
    // The rewritten state file is valid JSON again (atomic save path).
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version: number };
    assert.equal(parsed.version, 1);
  });

  it("drill 11: in-class chain guard — keeper refuses a wrong-chain RPC (7.6G F5)", async function () {
    const { beneficiary, keeperWallet } = await wallets();
    const { vaultAddr } = await setupVault(beneficiary.account!.address);
    await networkHelpers.time.increase(901);

    const keeper = makeKeeper(keeperWallet, [vaultAddr], statePath(), {
      expectedChainId: 1952, // local chain is 31337: must refuse
    });
    const nonceBefore = await txCount(keeper.keeperAddress);
    await assert.rejects(keeper.tick(), /Keeper chain guard/);
    assert.equal(await txCount(keeper.keeperAddress), nonceBefore, "no transaction may be attempted");
    assert.equal(await publicClient.getBalance({ address: vaultAddr }), ONE);
  });
});
