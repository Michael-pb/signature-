// NAND-only netlist for the vault status byte.
// Records are TAP-02 NAND: opcode 0x00, then two big-endian u24 signal indices.
// Signal 0 is constant 0 and signal 1 is constant 1. There are no LATCH or REF
// records. The last two signals are output bit 0 then output bit 1.

import type { NandRecord } from "./eval.ts";

export type { NandRecord };

type Signal = number;

class Builder {
  readonly nIn: number;
  private readonly gates: NandRecord[] = [];
  private readonly memo = new Map<string, Signal>();
  /** Gate signal of NOT(s) maps back to s, so a second inversion returns s. */
  private readonly notInput = new Map<Signal, Signal>();

  constructor(nIn: number) {
    this.nIn = nIn;
  }

  const0(): Signal {
    return 0;
  }

  const1(): Signal {
    return 1;
  }

  input(index: number): Signal {
    if (index < 0 || index >= this.nIn) throw new Error("input out of range");
    return 2 + index;
  }

  private emit(a: Signal, b: Signal): Signal {
    const out = 2 + this.nIn + this.gates.length;
    if (a < 0 || b < 0 || a >= out || b >= out) {
      throw new Error(`NAND input out of range (${a}, ${b}) -> ${out}`);
    }
    this.gates.push({ a, b });
    return out;
  }

  private emitNot(s: Signal): Signal {
    if (s === 0) return 1;
    if (s === 1) return 0;
    const inverted = this.notInput.get(s);
    if (inverted !== undefined) return inverted;
    const key = `${s},${s}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    const out = this.emit(s, s);
    this.memo.set(key, out);
    this.notInput.set(out, s);
    return out;
  }

  nand(a: Signal, b: Signal): Signal {
    if (a > b) {
      const swap = a;
      a = b;
      b = swap;
    }
    if (a === 0) return 1;
    if (a === b) return this.emitNot(a);
    if (a === 1) return this.emitNot(b);
    const key = `${a},${b}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    const out = this.emit(a, b);
    this.memo.set(key, out);
    return out;
  }

  /** A new gate, not reused, so the final outputs occupy the last signals. */
  forceNand(a: Signal, b: Signal): Signal {
    return this.emit(a, b);
  }

  not(s: Signal): Signal {
    return this.nand(s, s);
  }

  and(a: Signal, b: Signal): Signal {
    return this.not(this.nand(a, b));
  }

  or(a: Signal, b: Signal): Signal {
    return this.nand(this.not(a), this.not(b));
  }

  xor(a: Signal, b: Signal): Signal {
    if (a > b) {
      const swap = a;
      a = b;
      b = swap;
    }
    if (a === b) return 0;
    if (a === 0) return b;
    if (a === 1) return this.not(b);
    const nab = this.nand(a, b);
    return this.nand(this.nand(a, nab), this.nand(b, nab));
  }

  records(): readonly NandRecord[] {
    return this.gates;
  }
}

function bitsOf(builder: Builder, start: number, width: number): Signal[] {
  const bits: Signal[] = [];
  for (let i = 0; i < width; i++) bits.push(builder.input(start + i));
  return bits;
}

function constBits(builder: Builder, value: number, width: number): Signal[] {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error("constant does not fit in uint32");
  }
  const bits: Signal[] = [];
  for (let i = 0; i < width; i++) {
    bits.push((value >>> i) & 1 ? builder.const1() : builder.const0());
  }
  return bits;
}

function fullAdd(
  builder: Builder,
  a: Signal,
  b: Signal,
  cin: Signal,
): { sum: Signal; cout: Signal } {
  const xorAB = builder.xor(a, b);
  return {
    sum: builder.xor(xorAB, cin),
    cout: builder.nand(builder.nand(a, b), builder.nand(cin, xorAB)),
  };
}

/** LSB at index 0. The returned array is one bit wider than the wider input. */
function addBits(builder: Builder, xs: Signal[], ys: Signal[]): Signal[] {
  const width = Math.max(xs.length, ys.length);
  let cin = builder.const0();
  const sum: Signal[] = [];
  for (let i = 0; i < width; i++) {
    const step = fullAdd(
      builder,
      xs[i] ?? builder.const0(),
      ys[i] ?? builder.const0(),
      cin,
    );
    sum.push(step.sum);
    cin = step.cout;
  }
  sum.push(cin);
  return sum;
}

/** Unsigned a <= b. Both arrays are LSB at index 0 and the same width. */
function lte(builder: Builder, a: Signal[], b: Signal[]): Signal {
  if (a.length !== b.length) throw new Error("compare width mismatch");
  let gt = builder.const0();
  let lt = builder.const0();
  for (let i = a.length - 1; i >= 0; i--) {
    const undecided = builder.not(builder.or(gt, lt));
    const aGt = builder.and(a[i]!, builder.not(b[i]!));
    const bGt = builder.and(builder.not(a[i]!), b[i]!);
    gt = builder.or(gt, builder.and(undecided, aGt));
    lt = builder.or(lt, builder.and(undecided, bGt));
  }
  return builder.not(gt);
}

export type StatusNetlist = {
  readonly nIn: 128;
  readonly nOut: 2;
  readonly nState: 0;
  readonly records: readonly NandRecord[];
  readonly nand: number;
  readonly latch: 0;
  readonly ref: 0;
  readonly bytes: Uint8Array;
};

export function encodeNetlist(records: readonly NandRecord[]): Uint8Array {
  const bytes = new Uint8Array(records.length * 7);
  records.forEach((gate, index) => {
    if (gate.a > 0xff_ffff || gate.b > 0xff_ffff) {
      throw new Error("signal index does not fit in u24");
    }
    const offset = index * 7;
    bytes[offset] = 0x00;
    bytes[offset + 1] = (gate.a >> 16) & 0xff;
    bytes[offset + 2] = (gate.a >> 8) & 0xff;
    bytes[offset + 3] = gate.a & 0xff;
    bytes[offset + 4] = (gate.b >> 16) & 0xff;
    bytes[offset + 5] = (gate.b >> 8) & 0xff;
    bytes[offset + 6] = gate.b & 0xff;
  });
  return bytes;
}

export function decodeNetlist(bytes: Uint8Array): NandRecord[] {
  if (bytes.length % 7 !== 0) throw new Error("truncated NAND record");
  const records: NandRecord[] = [];
  for (let offset = 0; offset < bytes.length; offset += 7) {
    const opcode = bytes[offset];
    if (opcode !== 0x00) {
      throw new Error(`opcode 0x${opcode!.toString(16)} is not NAND`);
    }
    records.push({
      a: (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!,
      b: (bytes[offset + 4]! << 16) | (bytes[offset + 5]! << 8) | bytes[offset + 6]!,
    });
  }
  return records;
}

export function opcodeCensus(bytes: Uint8Array): {
  nand: number;
  latch: number;
  ref: number;
  other: number;
} {
  if (bytes.length % 7 !== 0) throw new Error("truncated NAND record");
  const census = { nand: 0, latch: 0, ref: 0, other: 0 };
  for (let offset = 0; offset < bytes.length; offset += 7) {
    const opcode = bytes[offset];
    if (opcode === 0x00) census.nand += 1;
    else if (opcode === 0x01) census.latch += 1;
    else if (opcode === 0x02) census.ref += 1;
    else census.other += 1;
  }
  return census;
}

/**
 * Combinational status circuit.
 * Input bits 0..31 lastCheckIn, 32..63 inactivity, 64..95 grace, 96..127 now.
 * Output bit 0 is Active|Claimable. Output bit 1 is Grace|Claimable.
 */
export function buildStatusNetlist(): StatusNetlist {
  const builder = new Builder(128);
  const last = bitsOf(builder, 0, 32);
  const inactivity = bitsOf(builder, 32, 32);
  const grace = bitsOf(builder, 64, 32);
  const now = bitsOf(builder, 96, 32);

  const validInactivity = builder.and(
    lte(builder, constBits(builder, 600, 32), inactivity),
    lte(builder, inactivity, constBits(builder, 315_360_000, 32)),
  );
  const validGrace = builder.and(
    lte(builder, constBits(builder, 300, 32), grace),
    lte(builder, grace, constBits(builder, 315_360_000, 32)),
  );
  const valid = builder.and(validInactivity, validGrace);

  const sum1 = addBits(builder, last, inactivity);
  const sum2 = addBits(builder, sum1, grace);
  if (sum1.length !== 33 || sum2.length !== 34) {
    throw new Error("deadline width is not 33 then 34 bits");
  }
  const now34 = [...now, builder.const0(), builder.const0()];
  const sum1Extended = [...sum1, builder.const0()];

  const withinCheckIn = lte(builder, now34, sum1Extended);
  const withinGrace = lte(builder, now34, sum2);
  const active = builder.and(valid, withinCheckIn);
  const inGrace = builder.and(
    valid,
    builder.and(builder.not(withinCheckIn), withinGrace),
  );
  const claimable = builder.and(valid, builder.not(withinGrace));

  const notActive = builder.not(active);
  const notGrace = builder.not(inGrace);
  const notClaimable = builder.not(claimable);
  const bit0 = builder.forceNand(notActive, notClaimable);
  const bit1 = builder.forceNand(notGrace, notClaimable);

  const records = builder.records();
  const signalCount = 2 + 128 + records.length;
  if (bit0 !== signalCount - 2 || bit1 !== signalCount - 1) {
    throw new Error("status outputs are not the last two signals");
  }
  const bytes = encodeNetlist(records);
  return {
    nIn: 128,
    nOut: 2,
    nState: 0,
    records,
    nand: records.length,
    latch: 0,
    ref: 0,
    bytes,
  };
}
