"use client";

import { useAccount, useChainId, useConnect, useDisconnect } from "wagmi";

import { xLayerTestnet } from "../lib/xlayer-testnet";

export function WalletStatus() {
  const { address, isConnected, status } = useAccount();
  const chainId = useChainId();
  const { connect, connectors, isPending, error } = useConnect();
  const { disconnect } = useDisconnect();
  const connector = connectors[0];
  const onTestnet = chainId === xLayerTestnet.id;

  return (
    <section className="panel">
      <h2>Wallet</h2>
      <p>
        wagmi and viem are configured for X Layer testnet only (chain id{" "}
        {xLayerTestnet.id}). Connecting a wallet does not create a vault and
        does not send OKB.
      </p>
      {isConnected ? (
        <>
          <p className="mono">{address}</p>
          <p>
            Active chain id {chainId}
            {onTestnet ? " · X Layer testnet" : " · not X Layer testnet"}
          </p>
          <button type="button" onClick={() => disconnect()}>
            Disconnect
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={connector === undefined || isPending}
          onClick={() => {
            if (connector === undefined) return;
            connect({ connector, chainId: xLayerTestnet.id });
          }}
        >
          {isPending ? "Waiting for wallet…" : "Connect wallet"}
        </button>
      )}
      {error ? <p className="error">{error.message}</p> : null}
      <p className="meta">Connection status: {status}</p>
    </section>
  );
}
