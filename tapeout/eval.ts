// One combinational beat of a NAND-only TAP-02 netlist.
// Bit i of a vector is bit (i mod 8) of byte floor(i / 8), LSB first.
// Outputs are the last nOut signals, in index order.
// Missing input bytes are rejected. They are not read as zero. A 128-input
// circuit requires exactly 16 bytes; any other width requires at least
// ceil(nIn / 8) bytes.

export type NandRecord = { readonly a: number; readonly b: number };

const MAX_PINS = 65_536;

function assertPinCount(name: string, value: number, min: number): void {
  if (!Number.isInteger(value) || value < min || value > MAX_PINS) {
    throw new Error(`${name} must be an integer from ${min} to ${MAX_PINS}`);
  }
}

function assertSignal(index: number, produced: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= produced) {
    throw new Error(
      "NAND signal index is negative, not an integer, or not yet available",
    );
  }
}

export function readBit(bytes: Uint8Array, index: number): number {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error("bit index is invalid");
  }
  const byteIndex = Math.floor(index / 8);
  if (byteIndex >= bytes.length) {
    throw new Error("input byte is missing");
  }
  return (bytes[byteIndex]! >> (index % 8)) & 1;
}

export function writeBit(bytes: Uint8Array, index: number, bit: number): void {
  if (bit === 0) return;
  bytes[Math.floor(index / 8)]! |= 1 << (index % 8);
}

export function evalNand(
  records: readonly NandRecord[],
  inputs: Uint8Array,
  nIn: number,
  nOut: number,
): Uint8Array {
  assertPinCount("nIn", nIn, 0);
  assertPinCount("nOut", nOut, 1);
  if (!(inputs instanceof Uint8Array)) {
    throw new Error("inputs must be a byte string");
  }
  const requiredBytes = Math.ceil(nIn / 8);
  if (nIn === 128) {
    if (inputs.length !== 16) {
      throw new Error("128-input circuit requires exactly 16 input bytes");
    }
  } else if (inputs.length < requiredBytes) {
    throw new Error(
      `input has ${inputs.length} bytes; need at least ${requiredBytes}`,
    );
  }
  if (records.length < nOut) throw new Error("too few signals for outputs");

  const signals = new Uint8Array(2 + nIn + records.length);
  signals[1] = 1;
  for (let i = 0; i < nIn; i++) signals[2 + i] = readBit(inputs, i);
  let produced = 2 + nIn;
  for (const gate of records) {
    assertSignal(gate.a, produced);
    assertSignal(gate.b, produced);
    signals[produced] = signals[gate.a]! & signals[gate.b]! ? 0 : 1;
    produced += 1;
  }
  const outputs = new Uint8Array(Math.ceil(nOut / 8));
  const firstOut = signals.length - nOut;
  for (let i = 0; i < nOut; i++) {
    writeBit(outputs, i, signals[firstOut + i]!);
  }
  return outputs;
}
