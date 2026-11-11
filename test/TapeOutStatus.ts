import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evalNand } from "../tapeout/eval.ts";
import {
  buildStatusNetlist,
  decodeNetlist,
  opcodeCensus,
} from "../tapeout/netlist.ts";
import {
  CLAIMABLE,
  deadlines,
  INVALID,
  packInputs,
  PACKING_WITNESS,
  statusByte,
  UINT32_MAX,
  unpackInputs,
} from "../tapeout/status.ts";

const NET = buildStatusNetlist();

function circuitByte(
  lastCheckIn: bigint,
  inactivityPeriod: bigint,
  gracePeriod: bigint,
  now: bigint,
): number {
  const output = evalNand(
    NET.records,
    packInputs(lastCheckIn, inactivityPeriod, gracePeriod, now),
    NET.nIn,
    NET.nOut,
  );
  assert.equal(output.length, 1);
  return output[0]!;
}

type Vector = {
  name: string;
  last: bigint;
  inactivity: bigint;
  grace: bigint;
  now: bigint;
  expected: number;
};

// Section 6 table, with the section 4 packing witness corrected to 0x03.
const VECTORS: readonly Vector[] = [
  {
    name: "packing witness",
    last: PACKING_WITNESS.lastCheckIn,
    inactivity: PACKING_WITNESS.inactivityPeriod,
    grace: PACKING_WITNESS.gracePeriod,
    now: PACKING_WITNESS.now,
    expected: CLAIMABLE,
  },
  {
    name: "active interior",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 300n,
    now: 1_000_000n,
    expected: 0x01,
  },
  {
    name: "exact check-in deadline",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 300n,
    now: 1_000_600n,
    expected: 0x01,
  },
  {
    name: "first grace second",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 300n,
    now: 1_000_601n,
    expected: 0x02,
  },
  {
    name: "exact grace deadline",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 300n,
    now: 1_000_900n,
    expected: 0x02,
  },
  {
    name: "first claimable second",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 300n,
    now: 1_000_901n,
    expected: 0x03,
  },
  {
    name: "minimum periods at lastCheckIn",
    last: 0n,
    inactivity: 600n,
    grace: 300n,
    now: 0n,
    expected: 0x01,
  },
  {
    name: "minimum periods at check-in deadline",
    last: 0n,
    inactivity: 600n,
    grace: 300n,
    now: 600n,
    expected: 0x01,
  },
  {
    name: "minimum periods first grace second",
    last: 0n,
    inactivity: 600n,
    grace: 300n,
    now: 601n,
    expected: 0x02,
  },
  {
    name: "minimum periods at grace deadline",
    last: 0n,
    inactivity: 600n,
    grace: 300n,
    now: 900n,
    expected: 0x02,
  },
  {
    name: "minimum periods first claimable second",
    last: 0n,
    inactivity: 600n,
    grace: 300n,
    now: 901n,
    expected: 0x03,
  },
  {
    name: "maximum periods interior",
    last: 1_000_000n,
    inactivity: 315_360_000n,
    grace: 315_360_000n,
    now: 1_000_000n,
    expected: 0x01,
  },
  {
    name: "maximum periods at check-in deadline",
    last: 1_000_000n,
    inactivity: 315_360_000n,
    grace: 315_360_000n,
    now: 316_360_000n,
    expected: 0x01,
  },
  {
    name: "maximum periods first grace second",
    last: 1_000_000n,
    inactivity: 315_360_000n,
    grace: 315_360_000n,
    now: 316_360_001n,
    expected: 0x02,
  },
  {
    name: "maximum periods at grace deadline",
    last: 1_000_000n,
    inactivity: 315_360_000n,
    grace: 315_360_000n,
    now: 631_720_000n,
    expected: 0x02,
  },
  {
    name: "maximum periods first claimable second",
    last: 1_000_000n,
    inactivity: 315_360_000n,
    grace: 315_360_000n,
    now: 631_720_001n,
    expected: 0x03,
  },
  {
    name: "inactivity 599",
    last: 1_000_000n,
    inactivity: 599n,
    grace: 300n,
    now: 1_000_000n,
    expected: INVALID,
  },
  {
    name: "inactivity 315360001",
    last: 1_000_000n,
    inactivity: 315_360_001n,
    grace: 300n,
    now: 1_000_000n,
    expected: INVALID,
  },
  {
    name: "grace 299",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 299n,
    now: 1_000_000n,
    expected: INVALID,
  },
  {
    name: "grace 315360001",
    last: 1_000_000n,
    inactivity: 600n,
    grace: 315_360_001n,
    now: 1_000_000n,
    expected: INVALID,
  },
  {
    name: "both periods low",
    last: 1_000_000n,
    inactivity: 599n,
    grace: 299n,
    now: 1_000_000n,
    expected: INVALID,
  },
  {
    name: "inactivity carry at now 0",
    last: 4_294_966_696n,
    inactivity: 600n,
    grace: 300n,
    now: 0n,
    expected: 0x01,
  },
  {
    name: "inactivity carry at last packable now",
    last: 4_294_966_696n,
    inactivity: 600n,
    grace: 300n,
    now: UINT32_MAX,
    expected: 0x01,
  },
  {
    name: "grace carry at check-in deadline",
    last: 4_000_000_000n,
    inactivity: 200_000_000n,
    grace: 315_360_000n,
    now: 4_200_000_000n,
    expected: 0x01,
  },
  {
    name: "grace carry first grace second",
    last: 4_000_000_000n,
    inactivity: 200_000_000n,
    grace: 315_360_000n,
    now: 4_200_000_001n,
    expected: 0x02,
  },
  {
    name: "grace carry at last packable now",
    last: 4_000_000_000n,
    inactivity: 200_000_000n,
    grace: 315_360_000n,
    now: UINT32_MAX,
    expected: 0x02,
  },
  {
    name: "uint32 max periods at now 0",
    last: UINT32_MAX,
    inactivity: UINT32_MAX,
    grace: UINT32_MAX,
    now: 0n,
    expected: INVALID,
  },
  {
    name: "uint32 max periods at last packable now",
    last: UINT32_MAX,
    inactivity: UINT32_MAX,
    grace: UINT32_MAX,
    now: UINT32_MAX,
    expected: INVALID,
  },
];

describe("TapeOut status reference", function () {
  it("section 4 packing witness deadlines are 601 and 901", function () {
    const { checkIn, grace } = deadlines(1n, 600n, 300n);
    assert.equal(checkIn, 601n);
    assert.equal(grace, 901n);
    assert.equal(statusByte(1n, 600n, 300n, 1_000_000n), 0x03);
    assert.notEqual(statusByte(1n, 600n, 300n, 1_000_000n), 0x01);
  });

  it("rejects a timestamp that does not fit in uint32", function () {
    const tooBig = UINT32_MAX + 1n;
    assert.throws(() => packInputs(tooBig, 600n, 300n, 0n), /uint32/);
    assert.throws(() => packInputs(0n, 600n, 300n, tooBig), /uint32/);
    assert.throws(() => statusByte(tooBig, 600n, 300n, 0n), /uint32/);
    assert.throws(() => statusByte(0n, 600n, 300n, tooBig), /uint32/);
  });

  it("does not treat the inactivity carry as a 32-bit wrap", function () {
    const last = 4_294_966_696n;
    assert.equal((last + 600n) % 2n ** 32n, 0n);
    assert.equal(deadlines(last, 600n, 300n).checkIn, 2n ** 32n);
    assert.equal(statusByte(last, 600n, 300n, UINT32_MAX), 0x01);
  });
});

describe("TapeOut NAND evaluator", function () {
  it("evaluates NAND, LSB-first bits, and output order", function () {
    assert.equal(evalNand([{ a: 0, b: 0 }], new Uint8Array(), 0, 1)[0], 0x01);
    assert.equal(
      evalNand([{ a: 2, b: 3 }], Uint8Array.of(0b11), 2, 1)[0],
      0x00,
    );
    assert.equal(
      evalNand([{ a: 2, b: 3 }], Uint8Array.of(0b01), 2, 1)[0],
      0x01,
    );
    assert.equal(
      evalNand([{ a: 2, b: 3 }], Uint8Array.of(0b11, 0xff), 2, 1)[0],
      0x00,
    );
    const notNotBit8 = [
      { a: 10, b: 10 },
      { a: 11, b: 11 },
    ];
    assert.equal(
      evalNand(notNotBit8, Uint8Array.of(0x00, 0x01), 9, 1)[0],
      0x01,
    );
    assert.equal(
      evalNand(notNotBit8, Uint8Array.of(0x00, 0x00), 9, 1)[0],
      0x00,
    );
    const invertedInputs = [
      { a: 2, b: 2 },
      { a: 3, b: 3 },
    ];
    assert.equal(evalNand(invertedInputs, Uint8Array.of(0b01), 2, 2)[0], 0x02);
    assert.equal(evalNand(invertedInputs, Uint8Array.of(0b00), 2, 2)[0], 0x03);
    assert.equal(evalNand(invertedInputs, Uint8Array.of(0b11), 2, 2)[0], 0x00);
    assert.equal(evalNand(invertedInputs, Uint8Array.of(0b10), 2, 2)[0], 0x01);
    assert.equal(
      evalNand([{ a: 2, b: 2 }], Uint8Array.of(0x00), 8, 1)[0],
      0x01,
    );
  });

  it("rejects a short input instead of treating the missing bytes as zero", function () {
    assert.throws(
      () => evalNand([{ a: 2, b: 2 }], new Uint8Array(), 8, 1),
      /at least 1/,
    );
    assert.throws(
      () => evalNand([{ a: 10, b: 10 }], Uint8Array.of(0x00), 9, 1),
      /at least 2/,
    );
    assert.throws(
      () => evalNand(NET.records, new Uint8Array(15), 128, 2),
      /exactly 16/,
    );
    assert.throws(
      () => evalNand(NET.records, new Uint8Array(17), 128, 2),
      /exactly 16/,
    );
    assert.throws(
      () => evalNand(NET.records, new Uint8Array(), 128, 2),
      /exactly 16/,
    );
  });

  it("rejects invalid pin counts and malformed signal indices", function () {
    const one = Uint8Array.of(0x00);
    const none = new Uint8Array();
    assert.throws(() => evalNand([{ a: 0, b: 0 }], none, -1, 1), /nIn/);
    assert.throws(() => evalNand([{ a: 0, b: 0 }], one, 1.5, 1), /nIn/);
    assert.throws(() => evalNand([{ a: 0, b: 0 }], none, 0, 0), /nOut/);
    assert.throws(() => evalNand([{ a: 0, b: 0 }], none, 0, -1), /nOut/);
    assert.throws(() => evalNand([{ a: 0, b: 0 }], none, 0, 1.5), /nOut/);
    assert.throws(() => evalNand([], none, 0, 1), /too few signals/);
    assert.throws(() => evalNand([{ a: -1, b: 0 }], one, 1, 1), /signal/);
    assert.throws(() => evalNand([{ a: 1.5, b: 0 }], one, 1, 1), /signal/);
    assert.throws(() => evalNand([{ a: 99, b: 0 }], one, 1, 1), /signal/);
    assert.throws(
      () => evalNand([{ a: Number.NaN, b: 0 }], one, 1, 1),
      /signal/,
    );
  });
});

describe("TapeOut status netlist", function () {
  it("is combinational NAND with 128 inputs and 2 outputs", function () {
    assert.equal(NET.nIn, 128);
    assert.equal(NET.nOut, 2);
    assert.equal(NET.nState, 0);
    assert.equal(NET.latch, 0);
    assert.equal(NET.ref, 0);
    assert.equal(NET.nand, NET.records.length);
    assert.equal(NET.nand, 2257);
    assert.equal(NET.bytes.length, NET.nand * 7);
    const census = opcodeCensus(NET.bytes);
    assert.deepEqual(census, {
      nand: NET.nand,
      latch: 0,
      ref: 0,
      other: 0,
    });
    assert.deepEqual(decodeNetlist(NET.bytes), NET.records);
  });

  it("every generated NAND reads only a signal that already exists", function () {
    let produced = 2 + NET.nIn;
    assert.equal(NET.records.length, 2257);
    for (const gate of NET.records) {
      assert.equal(Number.isInteger(gate.a), true);
      assert.equal(Number.isInteger(gate.b), true);
      assert.ok(gate.a >= 0 && gate.a < produced);
      assert.ok(gate.b >= 0 && gate.b < produced);
      produced += 1;
    }
    assert.equal(produced, 2 + NET.nIn + NET.records.length);
  });

  it("the last two gates are output bit 0 and then output bit 1", function () {
    const bit0Signal = 2 + NET.nIn + NET.records.length - 2;
    const bit1Signal = bit0Signal + 1;
    assert.equal(bit1Signal, 2 + NET.nIn + NET.records.length - 1);
    const bit0Gate = NET.records[NET.records.length - 2]!;
    const bit1Gate = NET.records[NET.records.length - 1]!;
    assert.ok(bit0Gate.a < bit0Signal && bit0Gate.b < bit0Signal);
    assert.ok(bit1Gate.a < bit1Signal && bit1Gate.b < bit1Signal);

    const active = circuitByte(1_000_000n, 600n, 300n, 1_000_000n);
    const grace = circuitByte(1_000_000n, 600n, 300n, 1_000_601n);
    const claimable = circuitByte(1n, 600n, 300n, 1_000_000n);
    const invalid = circuitByte(1_000_000n, 599n, 300n, 1_000_000n);
    assert.equal(active, 0x01);
    assert.equal(grace, 0x02);
    assert.equal(claimable, 0x03);
    assert.equal(invalid, 0x00);
    assert.equal(active & 1, 1);
    assert.equal((active >> 1) & 1, 0);
    assert.equal(grace & 1, 0);
    assert.equal((grace >> 1) & 1, 1);
    assert.equal(claimable & 1, 1);
    assert.equal((claimable >> 1) & 1, 1);
  });

  it("section 4 packing witness bytes evaluate to Claimable 0x03", function () {
    const packed = packInputs(1n, 600n, 300n, 1_000_000n);
    assert.deepEqual(
      packed,
      Uint8Array.from([
        0x01, 0x00, 0x00, 0x00, 0x58, 0x02, 0x00, 0x00, 0x2c, 0x01, 0x00, 0x00,
        0x40, 0x42, 0x0f, 0x00,
      ]),
    );
    assert.deepEqual(unpackInputs(packed), {
      lastCheckIn: 1n,
      inactivityPeriod: 600n,
      gracePeriod: 300n,
      now: 1_000_000n,
    });
    assert.equal(circuitByte(1n, 600n, 300n, 1_000_000n), 0x03);
  });

  it("matches every section 6 vector, including the corrected witness", function () {
    for (const vector of VECTORS) {
      const fromReference = statusByte(
        vector.last,
        vector.inactivity,
        vector.grace,
        vector.now,
      );
      const fromCircuit = circuitByte(
        vector.last,
        vector.inactivity,
        vector.grace,
        vector.now,
      );
      assert.equal(fromReference, vector.expected, `${vector.name} reference`);
      assert.equal(fromCircuit, vector.expected, `${vector.name} circuit`);
    }
    assert.equal(VECTORS[0]?.expected, 0x03);
  });

  it("matches the reference on 128 seeded uint32 inputs", function () {
    let state = 0x53494731;
    const next = () => {
      state = (state ^ (state << 13)) >>> 0;
      state = (state ^ (state >>> 17)) >>> 0;
      state = (state ^ (state << 5)) >>> 0;
      return BigInt(state);
    };
    for (let i = 0; i < 128; i++) {
      const last = next();
      const inactivity = next();
      const grace = next();
      const now = next();
      assert.equal(
        circuitByte(last, inactivity, grace, now),
        statusByte(last, inactivity, grace, now),
        `fuzz ${i} last=${last} inactivity=${inactivity} grace=${grace} now=${now}`,
      );
    }
  });
});
