import { xLayerTestnet } from "../lib/xlayer-testnet";
import { WalletStatus } from "./wallet-status";

export default function HomePage() {
  const rpcUrl = xLayerTestnet.rpcUrls.default.http[0];
  const explorerUrl = xLayerTestnet.blockExplorers.default.url;

  return (
    <main>
      <p className="eyebrow">X Layer testnet · toolchain shell</p>
      <h1>SIGNATURE</h1>
      <p className="lede">
        An inactivity-based contingency vault. The owner confirms they are
        still active. If they miss that check-in, and a grace period then
        ends, a chosen beneficiary can claim what was deposited.
      </p>

      <aside className="notice" role="note">
        <strong>Inactivity is not proof of death.</strong>
        <span>
          A missed check-in only means the owner did not confirm they are
          still active within the time they configured. It is not evidence
          that the owner has died, and it is not a legal finding of death.
        </span>
      </aside>

      <section className="panel">
        <h2>This milestone</h2>
        <p>
          The inheritance vault is not written yet. Nothing here can deploy a
          contract, hold funds, or call TapeOut. The network below is testnet
          only.
        </p>
        <dl>
          <div>
            <dt>Network</dt>
            <dd>{xLayerTestnet.name}</dd>
          </div>
          <div>
            <dt>Chain id</dt>
            <dd>{xLayerTestnet.id}</dd>
          </div>
          <div>
            <dt>Gas token</dt>
            <dd>{xLayerTestnet.nativeCurrency.symbol}</dd>
          </div>
          <div>
            <dt>RPC</dt>
            <dd className="mono">{rpcUrl}</dd>
          </div>
          <div>
            <dt>Explorer</dt>
            <dd>
              <a href={explorerUrl}>{explorerUrl}</a>
            </dd>
          </div>
        </dl>
      </section>

      <WalletStatus />
    </main>
  );
}
