// One combinational beat of a NAND-only TAP-02 netlist.
// Bit i of a vector is bit (i mod 8) of byte floor(i / 8), LSB first.
// Outputs are the last nOut signals, in index order.

export type NandRecord = { readonly a: number; readonly b: number };

export function readBit(bytes: Uint8Array, index: number): number {
  const byteIndex = Math.floor(index / 8);
  if (byteIndex >= bytes.length) return 0;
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
  if (nOut < 1) throw new Error("nOut must be at least 1");
  if (records.length < nOut) throw new Error("too few signals for outputs");
  const signals = new Uint8Array(2 + nIn + records.length);
  signals[1] = 1;
  for (let i = 0; i < nIn; i++) signals[2 + i] = readBit(inputs, i);
  let produced = 2 + nIn;
  for (const gate of records) {
    if (gate.a >= produced || gate.b >= produced) {
      throw new Error("NAND reads a future signal");
    }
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
