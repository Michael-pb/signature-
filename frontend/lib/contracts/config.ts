import { isAddress, type Address } from "viem";

/**
 * Contract deployment configuration.
 *
 * The factory address is read from the NEXT_PUBLIC_SIGNATURE_FACTORY_ADDRESS
 * environment variable and validated with Viem's isAddress().
 * When absent or invalid, the application renders a clear notice
 * that no factory is deployed and disables vault creation.
 *
 * Do not hardcode a factory address. The contracts have not been deployed.
 */

const rawFactoryAddress = process.env.NEXT_PUBLIC_SIGNATURE_FACTORY_ADDRESS?.trim();

export const FACTORY_ADDRESS: Address | undefined =
  rawFactoryAddress && isAddress(rawFactoryAddress)
    ? (rawFactoryAddress as Address)
    : undefined;

/**
 * Whether a factory address is configured and valid.
 * Components should check this before enabling vault creation controls.
 */
export const isFactoryConfigured = FACTORY_ADDRESS !== undefined;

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
