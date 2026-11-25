"use client";

import { useState } from "react";
import type { Address } from "viem";
import { isAddress, parseEther } from "viem";
import {
  useAccount,
  useBalance,
  useReadContract,
  useReadContracts,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";

import { signatureVaultAbi } from "../contracts/abis/signatureVaultAbi";
import { signatureVaultFactoryAbi } from "../contracts/abis/signatureVaultFactoryAbi";
import { getFactoryAddress, isFactoryConfiguredForChain } from "../contracts/config";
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
export function useOwnerVaults(ownerAddress?: Address) {
  const { address: connectedAddress, chainId } = useAccount();
  const targetAddress = ownerAddress ?? connectedAddress;
  const isCorrectNetwork = isSupportedChainId(chainId);
  const activeChainId = chainId && isSupportedChainId(chainId) ? chainId : targetChain.id;
  const factoryAddress = getFactoryAddress(activeChainId);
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
   */
  const createVault = async (
    beneficiary: Address,
    inactivityPeriodSeconds: bigint,
    gracePeriodSeconds: bigint,
    initialDepositOkb?: string
  ) => {
    const factoryAddress = getFactoryAddress(activeChainId);
    if (!factoryAddress) {
      throw new Error(`Factory contract address is not configured for network ${activeChainId}.`);
    }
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
      return hash;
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
   * Beneficiary claims full vault balance (Claimable state only).
   */
  const claim = async (vaultAddress: Address, recipient: Address) => {
    reset();
    try {
      const hash = await writeContractAsync({
        abi: signatureVaultAbi,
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
    claim,
    reset,
  };
}
