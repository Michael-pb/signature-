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
 * Legacy (v1) factory resolution.
 *
 * The factory deployed under the existing configuration
 * (NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS / NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS)
 * is the v1 factory: its vaults use the manual claim(recipient) flow and are
 * labeled "Legacy v1" in the dashboard. This is an alias of
 * getFactoryAddress() so the existing configuration keeps working unchanged.
 */
export function getLegacyFactoryAddress(chainId?: number): Address | undefined {
  return getFactoryAddress(chainId);
}

/**
 * Automatic-delivery (v2) factory resolution.
 *
 * Reads the dedicated *_V2 environment variables. Returns undefined until
 * the v2 factory has actually been deployed and configured — no address is
 * ever invented or defaulted here.
 * - X Layer Testnet (1952): NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2
 * - Hardhat Local (31337):   NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2
 */
export function getV2FactoryAddress(chainId?: number): Address | undefined {
  if (!chainId) return undefined;

  let rawAddress: string | undefined;
  if (chainId === 31337) {
    rawAddress = process.env.NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2?.trim();
  } else if (chainId === 1952) {
    rawAddress = process.env.NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2?.trim();
  }

  if (rawAddress && isAddress(rawAddress)) {
    return rawAddress as Address;
  }
  return undefined;
}

/** Whether the automatic-delivery (v2) factory is configured for the chain. */
export function isV2FactoryConfiguredForChain(chainId?: number): boolean {
  return getV2FactoryAddress(chainId) !== undefined;
}

export type VaultDeliveryMode = "automatic" | "legacy";

export interface CreationFactory {
  address: Address;
  mode: VaultDeliveryMode;
}

/**
 * Which factory new vaults are created on (Milestone 7.6G, Finding 3).
 *
 * When a v2 (automatic-delivery) factory is configured for the chain, new
 * vaults are created there and behave as automatic-delivery v2 vaults.
 * Only when no v2 factory is configured does creation fall back to the
 * legacy v1 factory (manual claim). Returns undefined when neither is
 * configured.
 */
export function getCreationFactory(chainId?: number): CreationFactory | undefined {
  const v2 = getV2FactoryAddress(chainId);
  if (v2) return { address: v2, mode: "automatic" };
  const legacy = getLegacyFactoryAddress(chainId);
  if (legacy) return { address: legacy, mode: "legacy" };
  return undefined;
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
