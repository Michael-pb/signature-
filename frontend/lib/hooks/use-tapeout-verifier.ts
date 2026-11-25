"use client";

import { useEffect, useState, useCallback } from "react";
import type { Address } from "viem";
import { isAddress } from "viem";
import { useAccount, usePublicClient } from "wagmi";

import { signatureVaultAbi } from "../contracts/abis/signatureVaultAbi";
import { targetChain, isSupportedChainId } from "../xlayer-testnet";
import {
  verifyNetlistIntegrity,
  verifyVaultStatusLocally,
  TapeOutStatusByte,
  EXPECTED_NETLIST_HASHES,
  EXPECTED_NETLIST_DIMENSIONS,
  type TapeOutVerificationState,
  type TapeOutStatusByteType,
  type SolidityVaultStatusType,
} from "../tapeout/verifier";

export type { TapeOutVerificationState };

export interface TapeOutVerifierResult {
  state: TapeOutVerificationState;
  statusBadgeText: string;
  isMatch: boolean;
  authoritativeStatus: SolidityVaultStatusType | undefined;
  tapeoutStatusByte: TapeOutStatusByteType | undefined;
  tapeoutStatusLabel: "Active" | "Grace" | "Claimable" | "Invalid" | "Unknown";
  pinnedBlockNumber?: bigint;
  pinnedTimestamp?: bigint;
  pinnedBlockHash?: string;
  netlistHashKeccak: string;
  netlistHashSha256: string;
  gateCount: number;
  circuitId?: bigint;
  isMainnetConfirmed: boolean;
  isLoading: boolean;
  error?: string;
  refetch: () => void;
}

export function useTapeOutVerifier(vaultAddress?: Address): TapeOutVerifierResult {
  const { chainId } = useAccount();
  const activeChainId = chainId && isSupportedChainId(chainId) ? chainId : targetChain.id;
  const publicClient = usePublicClient({ chainId: activeChainId });

  const [state, setState] = useState<TapeOutVerificationState>("PENDING_PUBLICATION");
  const [statusBadgeText, setStatusBadgeText] = useState<string>("Local TAP-02 Netlist Engine · Mainnet Pending");
  const [isMatch, setIsMatch] = useState<boolean>(true);
  const [authoritativeStatus, setAuthoritativeStatus] = useState<SolidityVaultStatusType | undefined>(undefined);
  const [tapeoutStatusByte, setTapeoutStatusByte] = useState<TapeOutStatusByteType | undefined>(undefined);
  const [tapeoutStatusLabel, setTapeoutStatusLabel] = useState<"Active" | "Grace" | "Claimable" | "Invalid" | "Unknown">("Unknown");
  const [pinnedBlockNumber, setPinnedBlockNumber] = useState<bigint | undefined>(undefined);
  const [pinnedTimestamp, setPinnedTimestamp] = useState<bigint | undefined>(undefined);
  const [pinnedBlockHash, setPinnedBlockHash] = useState<string | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // Check Mainnet Circuit Configuration
  const rawCircuitId = process.env.NEXT_PUBLIC_TAPEOUT_CIRCUIT_ID?.trim();
  const circuitId = rawCircuitId && !isNaN(Number(rawCircuitId)) ? BigInt(rawCircuitId) : undefined;
  // In accordance with Milestone 6.3.2 rules, a configured circuit ID is NOT evidence of publication or evaluation.
  // Live Mainnet verification is strictly required before isMainnetConfirmed can be true.
  const isMainnetConfirmed = false;

  const runVerification = useCallback(async () => {
    if (!vaultAddress || !isAddress(vaultAddress)) {
      return;
    }

    if (!publicClient) {
      setState("VERIFIER_OFFLINE");
      setStatusBadgeText("TapeOut Oracle Offline · Solidity Governs");
      setError("No RPC public client available for the active network.");
      return;
    }

    setIsLoading(true);
    setError(undefined);

    try {
      // 1. Verify netlist integrity upfront
      const integrity = verifyNetlistIntegrity();
      if (!integrity.isValid) {
        setState("TAMPERED_NETLIST");
        setStatusBadgeText("Netlist Hash Integrity Mismatch");
        setIsMatch(false);
        setError(`Netlist verification failed: ${integrity.errors.join("; ")}`);
        setIsLoading(false);
        return;
      }

      // 2. Block consistency model: Query latest block and pin timestamp
      const block = await publicClient.getBlock({ blockTag: "latest" });
      const currentBlockNumber = block.number;
      const currentTimestamp = block.timestamp;
      const currentBlockHash = block.hash;

      setPinnedBlockNumber(currentBlockNumber);
      setPinnedTimestamp(currentTimestamp);
      setPinnedBlockHash(currentBlockHash);

      // 3. Read vault state at that pinned block atomically
      const [lastCheckIn, inactivityPeriod, gracePeriod, onChainStatus] = await Promise.all([
        publicClient.readContract({
          address: vaultAddress,
          abi: signatureVaultAbi,
          functionName: "lastCheckIn",
          blockNumber: currentBlockNumber,
        }) as Promise<bigint>,
        publicClient.readContract({
          address: vaultAddress,
          abi: signatureVaultAbi,
          functionName: "inactivityPeriod",
          blockNumber: currentBlockNumber,
        }) as Promise<bigint>,
        publicClient.readContract({
          address: vaultAddress,
          abi: signatureVaultAbi,
          functionName: "gracePeriod",
          blockNumber: currentBlockNumber,
        }) as Promise<bigint>,
        publicClient.readContract({
          address: vaultAddress,
          abi: signatureVaultAbi,
          functionName: "status",
          blockNumber: currentBlockNumber,
        }) as Promise<number>,
      ]);

      // 4. Recheck blockHash to detect reorgs
      const verifyBlock = await publicClient.getBlock({ blockNumber: currentBlockNumber });
      if (verifyBlock.hash !== currentBlockHash) {
        setState("VERIFIER_OFFLINE");
        setStatusBadgeText("TapeOut Oracle Offline · Block Reorg Detected");
        setError("Chain reorg detected during block-pinned state retrieval.");
        setIsLoading(false);
        return;
      }

      const solidityStatus = onChainStatus as SolidityVaultStatusType;
      setAuthoritativeStatus(solidityStatus);

      // 5. Local TAP-02 netlist evaluation at pinned block timestamp
      const evalResult = verifyVaultStatusLocally(
        {
          lastCheckIn,
          inactivityPeriod,
          gracePeriod,
          now: currentTimestamp,
        },
        solidityStatus,
      );

      setTapeoutStatusByte(evalResult.tapeoutStatus);
      if (evalResult.tapeoutStatus === TapeOutStatusByte.Active) {
        setTapeoutStatusLabel("Active");
      } else if (evalResult.tapeoutStatus === TapeOutStatusByte.Grace) {
        setTapeoutStatusLabel("Grace");
      } else if (evalResult.tapeoutStatus === TapeOutStatusByte.Claimable) {
        setTapeoutStatusLabel("Claimable");
      } else {
        setTapeoutStatusLabel("Invalid");
      }

      // 6. State determination
      if (evalResult.tapeoutStatus === TapeOutStatusByte.Invalid) {
        setState("INVALID_OUTPUT");
        setStatusBadgeText("TapeOut Evaluator: Invalid Circuit Output (0x00)");
        setIsMatch(false);
        setError("TapeOut circuit evaluated to invalid status code 0x00.");
      } else if (!evalResult.matchesSolidity) {
        setState("DESYNCHRONIZED");
        setStatusBadgeText("State Mismatch · Solidity Governs");
        setIsMatch(false);
        setError(
          `Desynchronization: Solidity reports ${solidityStatus}, but TapeOut circuit evaluates to byte 0x${evalResult.tapeoutStatus.toString(16)}.`
        );
      } else {
        // Local TAP-02 evaluation matches Solidity status.
        // Under Milestone 6.3.2 rules, VERIFIED is strictly forbidden until live Mainnet evaluation succeeds.
        // If a circuit ID is configured, reflect that live evaluation is pending on Mainnet.
        setState("PENDING_PUBLICATION");
        if (circuitId !== undefined) {
          setStatusBadgeText(`Local TAP-02 Engine · Circuit #${circuitId.toString()} Awaiting Mainnet Eval`);
        } else {
          setStatusBadgeText("Local TAP-02 Netlist Engine · Mainnet Pending");
        }
        setIsMatch(true); // local TAP-02 matches Solidity
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setState("VERIFIER_OFFLINE");
      setStatusBadgeText("TapeOut Oracle Offline · Solidity Governs");
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [vaultAddress, publicClient, isMainnetConfirmed]);

  useEffect(() => {
    runVerification();
    const timer = setInterval(() => {
      runVerification();
    }, 15_000);
    return () => clearInterval(timer);
  }, [runVerification]);

  return {
    state,
    statusBadgeText,
    isMatch,
    authoritativeStatus,
    tapeoutStatusByte,
    tapeoutStatusLabel,
    pinnedBlockNumber,
    pinnedTimestamp,
    pinnedBlockHash,
    netlistHashKeccak: EXPECTED_NETLIST_HASHES.keccak256,
    netlistHashSha256: EXPECTED_NETLIST_HASHES.sha256,
    gateCount: EXPECTED_NETLIST_DIMENSIONS.gateCount,
    circuitId,
    isMainnetConfirmed,
    isLoading,
    error,
    refetch: runVerification,
  };
}
