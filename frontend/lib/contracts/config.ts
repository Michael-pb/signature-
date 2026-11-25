import { isAddress, type Address } from "viem";

/**
 * Contract deployment configuration.
 *
 * Factory addresses are strictly network-aware and resolved by chain ID:
 * - Hardhat Local (31337): reads NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS
 *   (or NEXT_PUBLIC_SIGNATURE_FACTORY_ADDRESS if on 31337 / local mode).
 * - X Layer Testnet (1952): reads NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS.
 *
 * If a factory is not configured for the active chain, getFactoryAddress() returns undefined.
 * It NEVER falls back to a generic address across networks.
 * All addresses are validated with Viem's isAddress() before use.
 */

export function getFactoryAddress(chainId?: number): Address | undefined {
  if (!chainId) return undefined;

  let rawAddress: string | undefined;

  if (chainId === 31337) {
    rawAddress =
      process.env.NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS?.trim() ||
      (process.env.NEXT_PUBLIC_CHAIN_ID === "31337" ||
      process.env.NEXT_PUBLIC_ENABLE_LOCAL_NETWORK === "true"
        ? process.env.NEXT_PUBLIC_SIGNATURE_FACTORY_ADDRESS?.trim()
        : undefined);
  } else if (chainId === 1952) {
    rawAddress = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS?.trim();
  }

  if (rawAddress && isAddress(rawAddress)) {
    return rawAddress as Address;
  }

  return undefined;
}

/**
 * Whether a factory address is configured and valid for the specified chain.
 */
export function isFactoryConfiguredForChain(chainId?: number): boolean {
  return getFactoryAddress(chainId) !== undefined;
}

/**
 * Target network factory address (default environment resolution).
 * Deprecated for multi-chain wallet interactions; use getFactoryAddress(chainId) instead.
 */
const defaultChainId =
  process.env.NEXT_PUBLIC_CHAIN_ID === "31337" ? 31337 : 1952;
export const FACTORY_ADDRESS: Address | undefined =
  getFactoryAddress(defaultChainId);

/**
 * Deprecated for multi-chain wallet interactions; use isFactoryConfiguredForChain(chainId) instead.
 */
export const isFactoryConfigured: boolean = FACTORY_ADDRESS !== undefined;

/**
 * Contract-defined period bounds (in seconds).
 * These match the Solidity constants in SignatureVault.sol.
 * Uses BigInt() constructor for ES2017 target compatibility.
 */
export const VAULT_CONSTANTS = {
  MIN_INACTIVITY_PERIOD: BigInt(600),
  MIN_GRACE_PERIOD: BigInt(300),
  MAX_PERIOD: BigInt(315360000), // ~10 years
} as const;
