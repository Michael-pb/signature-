/**
 * Safe, reusable frontend utilities.
 *
 * All token and timestamp operations use bigint to avoid floating-point
 * precision loss on large EVM values. Formatting helpers produce
 * human-readable strings without performing unsafe numeric conversions.
 * Uses BigInt() constructor for ES2017 target compatibility.
 */

const ZERO_BI = BigInt(0);
const WEI_PER_OKB = BigInt(10) ** BigInt(18);
const SECONDS_PER_DAY = BigInt(86400);
const SECONDS_PER_HOUR = BigInt(3600);
const SECONDS_PER_MINUTE = BigInt(60);

/**
 * Shorten an address to `0xAbCd…EfGh` format.
 * Returns the full address if it is shorter than 10 characters.
 */
export function shortenAddress(address: string, chars = 4): string {
  if (address.length < chars * 2 + 2) return address;
  return `${address.slice(0, chars + 2)}…${address.slice(-chars)}`;
}

/**
 * Format a bigint wei value as a human-readable OKB string.
 *
 * Uses string-based division to avoid floating-point precision loss.
 * Displays up to `decimals` fractional digits, trimming trailing zeros.
 * For non-zero amounts smaller than the requested display precision,
 * returns `< 0.00...1 OKB` rather than a truncated or dangling value.
 */
export function formatOkb(wei: bigint, decimals = 6): string {
  const whole = wei / WEI_PER_OKB;
  const remainder = wei % WEI_PER_OKB;

  if (remainder === ZERO_BI) {
    return `${whole.toString()} OKB`;
  }

  if (decimals <= 0) {
    return whole === ZERO_BI ? "< 1 OKB" : `${whole.toString()} OKB`;
  }

  // Pad remainder to 18 digits, then trim to requested precision.
  const fractional = remainder.toString().padStart(18, "0").slice(0, decimals);
  // Remove trailing zeros for cleaner display.
  const trimmed = fractional.replace(/0+$/, "");

  if (trimmed === "") {
    // Sub-precision value: remainder is positive but smaller than the display precision
    if (whole === ZERO_BI) {
      const minDisplay = `0.${"0".repeat(decimals - 1)}1`;
      return `< ${minDisplay} OKB`;
    }
    return `${whole.toString()} OKB`;
  }

  return `${whole.toString()}.${trimmed} OKB`;
}

/**
 * Break a duration in seconds into days, hours, minutes, seconds.
 * Accepts bigint to safely handle EVM uint256 timestamps.
 */
export function formatDuration(totalSeconds: bigint): string {
  if (totalSeconds <= ZERO_BI) return "0s";

  const days = totalSeconds / SECONDS_PER_DAY;
  const hours = (totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR;
  const minutes = (totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE;
  const seconds = totalSeconds % SECONDS_PER_MINUTE;

  const parts: string[] = [];
  if (days > ZERO_BI) parts.push(`${days}d`);
  if (hours > ZERO_BI) parts.push(`${hours}h`);
  if (minutes > ZERO_BI) parts.push(`${minutes}m`);
  if (seconds > ZERO_BI) parts.push(`${seconds}s`);

  return parts.join(" ");
}

/**
 * Format a Unix timestamp (bigint seconds) as a locale date/time string.
 * Returns "—" for zero or undefined values.
 *
 * The timestamp is converted to a Number only for Date construction;
 * this is safe because JavaScript dates are limited to ±8.64e15 ms
 * and all realistic EVM timestamps fit within that range.
 */
export function formatTimestamp(unixSeconds: bigint | undefined): string {
  if (unixSeconds === undefined || unixSeconds === ZERO_BI) return "—";
  const ms = Number(unixSeconds) * 1000;
  return new Date(ms).toLocaleString();
}

/**
 * Vault status labels matching the Solidity enum.
 *
 * Contract: Active = 0, Grace = 1, Claimable = 2.
 * This is NOT the TapeOut encoding.
 */
export const VAULT_STATUS_LABELS: Record<number, string> = {
  0: "Active",
  1: "Grace",
  2: "Claimable",
};
