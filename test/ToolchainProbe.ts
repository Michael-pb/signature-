import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { network } from "hardhat";

describe("ToolchainProbe", async function () {
  const { viem } = await network.create();
  const [owner, stranger] = await viem.getWalletClients();

  it("stores the initial message for the deploying owner", async function () {
    const probe = await viem.deployContract("ToolchainProbe", ["toolchain-ok"]);

    assert.equal(await probe.read.message(), "toolchain-ok");
    assert.equal(
      (await probe.read.owner()).toLowerCase(),
      owner.account.address.toLowerCase(),
    );
  });

  it("lets the owner update the message", async function () {
    const probe = await viem.deployContract("ToolchainProbe", ["toolchain-ok"]);

    await viem.assertions.emitWithArgs(
      probe.write.setMessage(["updated"]),
      probe,
      "MessageUpdated",
      ["toolchain-ok", "updated"],
    );

    assert.equal(await probe.read.message(), "updated");
  });

  it("rejects an update from another account", async function () {
    const probe = await viem.deployContract("ToolchainProbe", ["toolchain-ok"]);

    await assert.rejects(
      probe.write.setMessage(["nope"], { account: stranger.account }),
    );
    assert.equal(await probe.read.message(), "toolchain-ok");
  });
});
