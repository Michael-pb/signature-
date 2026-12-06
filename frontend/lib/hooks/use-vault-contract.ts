"use client";

import { useEffect, useState } from "react";
import type { AbiEvent, Address, PublicClient } from "viem";
import { isAddress, parseEther } from "viem";
import {
  useAccount,
  useBalance,
  usePublicClient,
  useReadContract,
  useReadContracts,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";

import { signatureVaultAbi } from "../contracts/abis/signatureVaultAbi";
import { signatureVaultLegacyAbi } from "../contracts/abis/signatureVaultLegacyAbi";
import { signatureVaultFactoryAbi } from "../contracts/abis/signatureVaultFactoryAbi";
import { getCreationFactory, getFactoryAddress, isFactoryConfiguredForChain } from "../contracts/config";
import { targetChain, isSupportedChainId } from "../xlayer-testnet";

/**
 * Vault status matching Solidity enum:
 * Active = 0, Grace = 1, Claimable = 2
 */
export enum VaultStatus {
  Active = 0,
  Grace = 1,
  Claimable = 2,
}

/**
 * Evidence of a completed v2 delivery, decoded from the vault's own
 * InheritanceDelivered event. A vault is "Delivered" ONLY when this event
 * exists — never merely because it is Claimable with a zero balance.
 */
export interface VaultDelivery {
  triggeredBy: Address;
  beneficiary: Address;
  amount: bigint;
  blockNumber: bigint;
}

export interface VaultDetails {
  address: Address;
  owner?: Address;
  beneficiary?: Address;
  inactivityPeriod?: bigint;
  gracePeriod?: bigint;
  lastCheckIn?: bigint;
  createdAt?: bigint;
  checkInDeadline?: bigint;
  graceDeadline?: bigint;
  status?: VaultStatus;
  balance?: bigint;
  /** Set only when an InheritanceDelivered event was found for this vault. */
  delivery?: VaultDelivery | null;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

/**
 * Hook to discover vaults belonging to an owner address via SignatureVaultFactory.getVaults(owner).
 *
 * Resolves the factory address dynamically by active network chain ID.
 * - On supported network with valid factory: queries factory index.
 * - On network without factory (e.g. X Layer Testnet before deployment): disables query gracefully.
 * - Preserves error states without letting 12s background polling overwrite error views with loading spinners.
 */
export function useOwnerVaults(
  ownerAddress?: Address,
  options?: { factoryAddress?: Address | null }
) {
  const { address: connectedAddress, chainId } = useAccount();
  const targetAddress = ownerAddress ?? connectedAddress;
  const isCorrectNetwork = isSupportedChainId(chainId);
  const activeChainId = chainId && isSupportedChainId(chainId) ? chainId : targetChain.id;
  // An explicit factoryAddress (e.g. the v2 factory) overrides the default
  // resolution; an explicit null means "no factory" and disables the query
  // instead of falling back to the legacy factory.
  const factoryAddress =
    options?.factoryAddress !== undefined
      ? (options.factoryAddress ?? undefined)
      : getFactoryAddress(activeChainId);
  const isFactoryReady = factoryAddress !== undefined;

  const {
    data,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = useReadContract({
    abi: signatureVaultFactoryAbi,
    address: factoryAddress,
    functionName: "getVaults",
    args: targetAddress ? [targetAddress] : undefined,
    chainId: activeChainId,
    query: {
      enabled: Boolean(
        isCorrectNetwork &&
        isFactoryReady &&
        factoryAddress &&
        targetAddress &&
        isAddress(targetAddress)
      ),
      refetchInterval: (query) => {
        // Pause automatic polling if an error has occurred to prevent UI flickering
        if (query.state.error) return false;
        return 12_000;
      },
      retry: (failureCount, queryError) => {
        // Do not retry on deterministic contract execution reverts
        const msg = queryError instanceof Error ? queryError.message : String(queryError);
        if (msg.toLowerCase().includes("revert")) return false;
        return failureCount < 1;
      },
    },
  });

  const vaults: Address[] = Array.isArray(data) ? (data as Address[]) : [];

  return {
    vaults,
    count: vaults.length,
    isLoading: isLoading && !error,
    isInitialLoading: isLoading && !error,
    isFetching,
    isError,
    error,
    factoryAddress,
    isFactoryConfigured: isFactoryReady,
    refetch,
  };
}

/**
 * Bounded backward search for a vault's InheritanceDelivered event.
 *
 * The X Layer testnet RPC caps eth_getLogs at 100 blocks per call, so the
 * search walks backwards from the chain head in 100-block chunks (three at
 * a time) and stops at the first event found. The first search covers at
 * most DELIVERY_SEARCH_MAX_BLOCKS behind the head — the same bound the
 * keeper uses — and a per-vault coverage cache makes repeat views scan
 * only blocks that are new since the previous search. A delivery is
 * immutable once it happens, so a found event is cached as final.
 */
const DELIVERY_SEARCH_MAX_BLOCKS = BigInt(50_000);
const DELIVERY_SEARCH_CHUNK = BigInt(100);

const deliverySearchCache = new Map<
  string,
  { coveredFrom: bigint; coveredTo: bigint; delivery: VaultDelivery | null }
>();

async function searchDelivery(
  publicClient: PublicClient,
  vaultAddress: Address,
): Promise<VaultDelivery | null> {
  const key = vaultAddress.toLowerCase();
  const cached = deliverySearchCache.get(key);
  if (cached?.delivery) return cached.delivery;

  const event = signatureVaultAbi.find(
    (e) => e.type === "event" && e.name === "InheritanceDelivered",
  ) as AbiEvent | undefined;
  if (!event) return null;

  const head = await publicClient.getBlockNumber();
  let rangeFrom: bigint;
  let rangeTo: bigint;
  if (cached) {
    if (head <= cached.coveredTo) return null;
    rangeFrom = cached.coveredTo + BigInt(1);
    rangeTo = head;
  } else {
    rangeFrom =
      head > DELIVERY_SEARCH_MAX_BLOCKS ? head - DELIVERY_SEARCH_MAX_BLOCKS + BigInt(1) : BigInt(0);
    rangeTo = head;
  }

  let delivery: VaultDelivery | null = null;
  for (let end = rangeTo; end >= rangeFrom && !delivery; ) {
    const batch: Array<[bigint, bigint]> = [];
    for (let i = 0; i < 3 && end >= rangeFrom; i++) {
      const start =
        end - DELIVERY_SEARCH_CHUNK + BigInt(1) > rangeFrom
          ? end - DELIVERY_SEARCH_CHUNK + BigInt(1)
          : rangeFrom;
      batch.push([start, end]);
      end = start - BigInt(1);
    }
    const results = await Promise.all(
      batch.map(([fromBlock, toBlock]) =>
        publicClient.getLogs({ address: vaultAddress, event, fromBlock, toBlock }),
      ),
    );
    for (const logs of results) {
      if (logs.length > 0) {
        const log = logs[logs.length - 1];
        const args = log.args as unknown as {
          triggeredBy: Address;
          beneficiary: Address;
          amount: bigint;
        };
        delivery = {
          triggeredBy: args.triggeredBy,
          beneficiary: args.beneficiary,
          amount: args.amount,
          blockNumber: log.blockNumber ?? BigInt(0),
        };
        break;
      }
    }
  }

  deliverySearchCache.set(key, {
    coveredFrom: cached?.coveredFrom ?? rangeFrom,
    coveredTo: rangeTo,
    delivery,
  });
  return delivery;
}

/**
 * Hook to fetch on-chain details and balance for an individual SignatureVault.
 */
export function useVaultDetails(vaultAddress?: Address): VaultDetails {
  const { chainId } = useAccount();
  const activeChainId = chainId && isSupportedChainId(chainId) ? chainId : targetChain.id;
  const isValid = Boolean(vaultAddress && isAddress(vaultAddress));

  const {
    data,
    isLoading: isContractsLoading,
    isError: isContractsError,
    refetch: refetchContracts,
  } = useReadContracts({
    contracts: isValid && vaultAddress
      ? [
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "owner", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "beneficiary", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "inactivityPeriod", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "gracePeriod", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "lastCheckIn", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "createdAt", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "checkInDeadline", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "graceDeadline", chainId: activeChainId },
          { abi: signatureVaultAbi, address: vaultAddress, functionName: "status", chainId: activeChainId },
        ]
      : [],
    query: {
      enabled: isValid,
      refetchInterval: 10_000,
    },
  });

  const {
    data: balanceData,
    isLoading: isBalanceLoading,
    refetch: refetchBalance,
  } = useBalance({
    address: vaultAddress,
    chainId: activeChainId,
    query: {
      enabled: isValid,
      refetchInterval: 10_000,
    },
  });

  const refetchAll = () => {
    refetchContracts();
    refetchBalance();
  };

  const owner = data?.[0]?.result as Address | undefined;
  const beneficiary = data?.[1]?.result as Address | undefined;
  const inactivityPeriod = data?.[2]?.result as bigint | undefined;
  const gracePeriod = data?.[3]?.result as bigint | undefined;
  const lastCheckIn = data?.[4]?.result as bigint | undefined;
  const createdAt = data?.[5]?.result as bigint | undefined;
  const checkInDeadline = data?.[6]?.result as bigint | undefined;
  const graceDeadline = data?.[7]?.result as bigint | undefined;
  const status = data?.[8]?.result as VaultStatus | undefined;
  const balance = balanceData?.value;

  // Delivered detection: only meaningful for a Claimable vault whose
  // balance has reached zero. Runs the bounded event search above; the
  // result stays null until an InheritanceDelivered event actually
  // exists, so an empty-but-undelivered vault is never shown as delivered.
  const publicClient = usePublicClient({ chainId: activeChainId });
  const [delivery, setDelivery] = useState<VaultDelivery | null>(null);
  useEffect(() => {
    if (!publicClient || !isValid || !vaultAddress) return;
    if (status !== VaultStatus.Claimable || balance === undefined || balance > BigInt(0)) return;
    let cancelled = false;
    searchDelivery(publicClient, vaultAddress)
      .then((found) => {
        if (!cancelled && found) setDelivery(found);
      })
      .catch(() => {
        // RPC failure leaves delivery unknown (null); the vault keeps
        // showing Claimable rather than a guessed state.
      });
    return () => {
      cancelled = true;
    };
  }, [publicClient, isValid, vaultAddress, status, balance]);

  return {
    address: vaultAddress as Address,
    owner,
    beneficiary,
    inactivityPeriod,
    gracePeriod,
    lastCheckIn,
    createdAt,
    checkInDeadline,
    graceDeadline,
    status,
    balance,
    delivery,
    isLoading: isContractsLoading || isBalanceLoading,
    isError: isContractsError,
    refetch: refetchAll,
  };
}

/**
 * Hook to execute vault actions and creation with transaction state tracking.
 */
export function useVaultTransactions() {
  const { chainId } = useAccount();
  const activeChainId = chainId && isSupportedChainId(chainId) ? chainId : targetChain.id;
  const [txHash, setTxHash] = useState<Address | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);

  const {
    writeContractAsync,
    isPending: isWritePending,
    reset: resetWrite,
  } = useWriteContract();

  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    error: receiptError,
  } = useWaitForTransactionReceipt({
    hash: txHash,
    chainId: activeChainId,
  });

  const reset = () => {
    setTxHash(undefined);
    setActionError(null);
    resetWrite();
  };

  /**
   * Create a new contingency vault via SignatureVaultFactory.createVault.
   *
   * 7.6G Finding 3: creation targets the v2 (automatic-delivery) factory
   * whenever one is configured for the active chain, and falls back to the
   * legacy v1 factory only when it is not. The resolved mode is returned
   * alongside the hash so the UI can label the new vault correctly.
   */
  const createVault = async (
    beneficiary: Address,
    inactivityPeriodSeconds: bigint,
    gracePeriodSeconds: bigint,
    initialDepositOkb?: string
  ) => {
    const creation = getCreationFactory(activeChainId);
    if (!creation) {
      throw new Error(`Factory contract address is not configured for network ${activeChainId}.`);
    }
    const factoryAddress = creation.address;
    reset();

    const value = initialDepositOkb && parseFloat(initialDepositOkb) > 0
      ? parseEther(initialDepositOkb)
      : BigInt(0);

    try {
      const hash = await writeContractAsync({
        abi: signatureVaultFactoryAbi,
        address: factoryAddress,
        functionName: "createVault",
        args: [beneficiary, inactivityPeriodSeconds, gracePeriodSeconds],
        value,
        chainId: activeChainId,
      });
      setTxHash(hash);
      return { hash, mode: creation.mode };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to submit createVault transaction";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * Owner Check-In to reset the inactivity deadline.
   */
  const checkIn = async (vaultAddress: Address) => {
    reset();
    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
        address: vaultAddress,
        functionName: "checkIn",
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to execute check-in";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * Owner Deposit native OKB into the vault.
   */
  const deposit = async (vaultAddress: Address, okbAmount: string) => {
    reset();
    const value = parseEther(okbAmount);
    if (value <= BigInt(0)) {
      throw new Error("Deposit amount must be greater than zero.");
    }

    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
        address: vaultAddress,
        functionName: "deposit",
        value,
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to deposit OKB";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * Owner Withdrawal of native OKB from the vault.
   */
  const withdraw = async (vaultAddress: Address, okbAmount: string) => {
    reset();
    const amount = parseEther(okbAmount);
    if (amount <= BigInt(0)) {
      throw new Error("Withdrawal amount must be greater than zero.");
    }

    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
        address: vaultAddress,
        functionName: "withdraw",
        args: [amount],
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to withdraw OKB";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * Owner updates designated beneficiary (Active state only).
   */
  const setBeneficiary = async (vaultAddress: Address, newBeneficiary: Address) => {
    reset();
    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
        address: vaultAddress,
        functionName: "setBeneficiary",
        args: [newBeneficiary],
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to update beneficiary";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * Trigger automatic delivery of the full vault balance to the stored
   * beneficiary (v2 vaults, Claimable state only). Permissionless: any
   * connected wallet may call it. The caller pays the gas; the contract —
   * never the caller — chooses the recipient, and the beneficiary submits
   * no transaction.
   */
  const executeClaim = async (vaultAddress: Address) => {
    reset();
    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
        address: vaultAddress,
        functionName: "executeClaim",
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to trigger delivery";
      setActionError(msg);
      throw err;
    }
  };

  /**
   * LEGACY v1 only: beneficiary claims to a chosen recipient via the old
   * claim(recipient) function. Kept solely so vaults created by the v1
   * factory remain operable; v2 vaults have no recipient-selectable path.
   */
  const claimLegacy = async (vaultAddress: Address, recipient: Address) => {
    reset();
    try {
      const hash = await writeContractAsync({
        abi: signatureVaultLegacyAbi,
        address: vaultAddress,
        functionName: "claim",
        args: [recipient],
        chainId: activeChainId,
      });
      setTxHash(hash);
      return hash;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to claim vault balance";
      setActionError(msg);
      throw err;
    }
  };

  return {
    txHash,
    isWritePending,
    isConfirming,
    isConfirmed,
    error: actionError || (receiptError ? receiptError.message : null),
    createVault,
    checkIn,
    deposit,
    withdraw,
    setBeneficiary,
    executeClaim,
    claimLegacy,
    reset,
  };
}
