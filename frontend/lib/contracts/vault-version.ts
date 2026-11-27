import type { Address, PublicClient } from "viem";

import { signatureVaultAbi } from "./abis/signatureVaultAbi.ts";

/**
 * Vault version probing for the manual lookup (Milestone 7.6G, Finding 7).
 *
 * v1 and v2 vaults expose identical read functions, so the UI cannot tell
 * them apart from reads alone. But only v2 implements executeClaim(): a
 * read-only simulation of it is therefore a reliable version probe —
 * - success, or a revert carrying ANY decoded vault error (NotClaimable,
 *   EmptyVault, TransferFailed, ...), proves the function exists: v2.
 * - a revert with no return data at all means the function is absent: v1.
 * Anything else (RPC failure, undecodable data) is "unknown" and the UI
 * must fall back to the user's selected mode without complaint.
 *
 * The probe is a simulation (eth_call): it costs no gas and needs no
 * signature.
 */

export type ProbeOutcome =
  | { kind: "success" }
  | { kind: "revert"; errorName?: string }
  | { kind: "noData" }
  | { kind: "error" };

export type VaultVersionGuess = "v2" | "v1" | "unknown";

/** Pure classification of a probe outcome — unit-tested. */
export function classifyVaultVersionProbe(outcome: ProbeOutcome): VaultVersionGuess {
  switch (outcome.kind) {
    case "success":
      return "v2";
    case "revert":
      // A decoded vault error proves executeClaim() exists on the contract.
      return outcome.errorName ? "v2" : "unknown";
    case "noData":
      // Execution reverted with empty return data: no such function.
      return "v1";
    default:
      return "unknown";
  }
}

function outcomeFromError(err: unknown): ProbeOutcome {
  let cur: unknown = err;
  for (let depth = 0; depth < 6 && cur !== null && typeof cur === "object"; depth++) {
    const data = (cur as { data?: unknown }).data;
    if (data !== null && typeof data === "object") {
      const name = (data as { errorName?: unknown }).errorName;
      if (typeof name === "string" && name.length > 0) {
        return { kind: "revert", errorName: name };
      }
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/execution reverted|returned no data|does not exist/i.test(message)) {
    return { kind: "noData" };
  }
  return { kind: "error" };
}

/** Run the read-only executeClaim() simulation probe against a vault. */
export async function probeVaultVersion(
  publicClient: PublicClient,
  vaultAddress: Address,
): Promise<VaultVersionGuess> {
  try {
    await publicClient.simulateContract({
      address: vaultAddress,
      abi: signatureVaultAbi,
      functionName: "executeClaim",
    });
    return classifyVaultVersionProbe({ kind: "success" });
  } catch (err) {
    return classifyVaultVersionProbe(outcomeFromError(err));
  }
}
