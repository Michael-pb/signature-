import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

// 1. Mock window & EIP-1193 Provider before importing wagmi
class MockEIP1193Provider extends EventEmitter {
  constructor(initialChainIdHex = "0x7a0") {
    super();
    this.chainIdHex = initialChainIdHex;
    this.accounts = ["0xb754321098765432109876543210987654320323"];
  }

  async request({ method, params }) {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return this.accounts;
      case "eth_chainId":
        return this.chainIdHex;
      case "wallet_switchEthereumChain": {
        const targetChainIdHex = params?.[0]?.chainId;
        if (targetChainIdHex === "0xerror") {
          const err = new Error("User rejected the request.");
          err.code = 4001;
          throw err;
        }
        this.chainIdHex = targetChainIdHex;
        this.emit("chainChanged", targetChainIdHex);
        return null;
      }
      default:
        return null;
    }
  }
}

const mockProvider = new MockEIP1193Provider("0x7a0"); // 1952 in hex

global.window = {
  ethereum: mockProvider,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
};

// 2. Import Wagmi & Viem modules from frontend dependencies
const { createConfig } = await import("wagmi");
const { connect, disconnect, switchChain } = await import("wagmi/actions");
const { injected } = await import("wagmi/connectors");
const { defineChain } = await import("viem");

const xLayerTestnet = defineChain({
  id: 1952,
  name: "X Layer Testnet",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: { default: { http: ["https://xlayertestrpc.okx.com"] } },
});

function getActiveAccountChainId(config) {
  const currentUid = config.state.current;
  if (!currentUid) return undefined;
  const connection = config.state.connections.get(currentUid);
  return connection?.chainId;
}

test("SIGNATURE Wallet Network State & Switch Machine", async (t) => {
  const config = createConfig({
    chains: [xLayerTestnet],
    connectors: [injected({ target: () => ({ id: "mock-wallet", name: "Mock Wallet", provider: mockProvider }) })],
    multiInjectedProviderDiscovery: false,
  });

  await t.test("Initial state: disconnected", () => {
    assert.equal(config.state.current, null);
    const activeChainId = getActiveAccountChainId(config);
    assert.equal(activeChainId, undefined);
  });

  await t.test("Connects on X Layer Testnet (Chain ID 1952)", async () => {
    mockProvider.chainIdHex = "0x7a0"; // 1952
    const connector = config.connectors[0];
    await connect(config, { connector, chainId: 1952 });

    const activeChainId = getActiveAccountChainId(config);
    assert.equal(activeChainId, 1952);
    const isCorrectNetwork = activeChainId === xLayerTestnet.id;
    assert.equal(isCorrectNetwork, true, "Should detect correct network on 1952");
  });

  await t.test("Detects switch to Ethereum Mainnet (Chain ID 1)", async () => {
    mockProvider.chainIdHex = "0x1"; // 1
    mockProvider.emit("chainChanged", "0x1");

    const activeChainId = getActiveAccountChainId(config);
    assert.equal(activeChainId, 1, "useAccount().chainId must reflect 1");

    // Note: config.state.chainId remains 1952 because Wagmi does not switch store chainId
    // to unconfigured chains. This confirms why useAccount().chainId is necessary.
    assert.equal(config.state.chainId, 1952, "config.state.chainId stays 1952");

    const isCorrectNetwork = activeChainId === xLayerTestnet.id;
    assert.equal(isCorrectNetwork, false, "Must detect wrong network when on Chain ID 1");
  });

  await t.test("Detects switch back to X Layer Testnet (Chain ID 1952)", async () => {
    mockProvider.chainIdHex = "0x7a0"; // 1952
    mockProvider.emit("chainChanged", "0x7a0");

    const activeChainId = getActiveAccountChainId(config);
    assert.equal(activeChainId, 1952, "useAccount().chainId must reflect 1952");
    const isCorrectNetwork = activeChainId === xLayerTestnet.id;
    assert.equal(isCorrectNetwork, true, "Must detect correct network on 1952 restoration");
  });

  await t.test("Graceful rejection on switchChain error", async () => {
    await assert.rejects(
      async () => {
        // Trigger error branch via mock
        await switchChain(config, { chainId: 999999 });
      },
      (err) => {
        assert.ok(err);
        return true;
      }
    );

    // Ensure connection is not destroyed by a failed switch
    assert.ok(config.state.current !== null);
    assert.equal(getActiveAccountChainId(config), 1952);
  });

  await t.test("Disconnect cleans up connection", async () => {
    await disconnect(config);
    assert.equal(config.state.current, null);
    assert.equal(getActiveAccountChainId(config), undefined);
  });
});
