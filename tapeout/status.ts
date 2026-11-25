// Reference for SignatureVault.status over values that fit in four uint32
// inputs. Deadlines use bigint addition, so they do not wrap at 2^32.
// Periods outside the vault's inclusive bounds return 0x00. Values above
// uint32 are not a circuit result: packInputs rejects them.

export const MIN_INACTIVITY_PERIOD = BigInt(600);
export const MIN_GRACE_PERIOD = BigInt(300);
export const MAX_PERIOD = BigInt(315_360_000);
export const UINT32_MAX = BigInt(4_294_967_295);

// Section 4 packing witness. check-in deadline is 601 and grace deadline is
// 901. now is 1_000_000, which is after 901, so the byte is Claimable 0x03.
// An earlier note that expected Active 0x01 was wrong.
export const PACKING_WITNESS = {
  lastCheckIn: BigInt(1),
  inactivityPeriod: BigInt(600),
  gracePeriod: BigInt(300),
  now: BigInt(1_000_000),
  expected: 0x03,
} as const;

export const ACTIVE = 0x01;
export const GRACE = 0x02;
export const CLAIMABLE = 0x03;
export const INVALID = 0x00;

export function deadlines(
  lastCheckIn: bigint,
  inactivityPeriod: bigint,
  gracePeriod: bigint,
): { checkIn: bigint; grace: bigint } {
  const checkIn = lastCheckIn + inactivityPeriod;
  return { checkIn, grace: checkIn + gracePeriod };
}

export function periodsValid(
  inactivityPeriod: bigint,
  gracePeriod: bigint,
): boolean {
  return (
    inactivityPeriod >= MIN_INACTIVITY_PERIOD &&
    inactivityPeriod <= MAX_PERIOD &&
    gracePeriod >= MIN_GRACE_PERIOD &&
    gracePeriod <= MAX_PERIOD
  );
}

/** Status byte for four packable uint32 inputs. Does not truncate. */
export function statusByte(
  lastCheckIn: bigint,
  inactivityPeriod: bigint,
  gracePeriod: bigint,
  now: bigint,
): number {
  for (const value of [lastCheckIn, inactivityPeriod, gracePeriod, now]) {
    if (value < BigInt(0) || value > UINT32_MAX) {
      throw new Error("value is outside uint32 and must not be truncated");
    }
  }
  if (!periodsValid(inactivityPeriod, gracePeriod)) return INVALID;
  const { checkIn, grace } = deadlines(
    lastCheckIn,
    inactivityPeriod,
    gracePeriod,
  );
  if (now <= checkIn) return ACTIVE;
  if (now <= grace) return GRACE;
  return CLAIMABLE;
}

function writeUint32(target: Uint8Array, offset: number, value: bigint): void {
  const n = Number(value);
  target[offset] = n & 0xff;
  target[offset + 1] = (n >>> 8) & 0xff;
  target[offset + 2] = (n >>> 16) & 0xff;
  target[offset + 3] = (n >>> 24) & 0xff;
}

function readUint32(source: Uint8Array, offset: number): bigint {
  return (
    BigInt(source[offset]!) |
    (BigInt(source[offset + 1]!) << BigInt(8)) |
    (BigInt(source[offset + 2]!) << BigInt(16)) |
    (BigInt(source[offset + 3]!) << BigInt(24))
  );
}

/** 16 bytes, LSB first: lastCheckIn, inactivity, grace, now. */
export function packInputs(
  lastCheckIn: bigint,
  inactivityPeriod: bigint,
  gracePeriod: bigint,
  now: bigint,
): Uint8Array {
  for (const value of [lastCheckIn, inactivityPeriod, gracePeriod, now]) {
    if (value < BigInt(0) || value > UINT32_MAX) {
      throw new Error("value is outside uint32 and must not be truncated");
    }
  }
  const out = new Uint8Array(16);
  writeUint32(out, 0, lastCheckIn);
  writeUint32(out, 4, inactivityPeriod);
  writeUint32(out, 8, gracePeriod);
  writeUint32(out, 12, now);
  return out;
}

export function unpackInputs(bytes: Uint8Array): {
  lastCheckIn: bigint;
  inactivityPeriod: bigint;
  gracePeriod: bigint;
  now: bigint;
} {
  if (bytes.length !== 16) {
    throw new Error("status inputs are exactly 16 bytes");
  }
  return {
    lastCheckIn: readUint32(bytes, 0),
    inactivityPeriod: readUint32(bytes, 4),
    gracePeriod: readUint32(bytes, 8),
    now: readUint32(bytes, 12),
  };
}
