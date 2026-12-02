// Bundled-variant guard (phase 2). Prepared 2026-11-30; finalized
// 2026-12-02: the expected address comes from the KEEPER_ADDRESS
// environment value (a GitHub repository variable in the workflow),
// so rotation needs no code change. Solves the open item in ACTIONS_KEEPER.DRAFT.md:
// "the bundled variant needs a guard that works without node_modules".
//
// Why this works with no install: the address is derived with Node's
// built-in crypto only — createECDH('secp256k1') for the public key and
// a small self-contained Keccak-256 (BigInt lanes, ~60 lines) for the
// hash. No ethers, no viem, no node_modules, no network.
// The keeper bundle itself cannot be reused for this: it runs main() on
// load, so importing it would start the keeper.
//
// Usage (workflow, bundled variant):
//   KEEPER_PRIVATE_KEY=${{ secrets.KEEPER_PRIVATE_KEY }} node keeper/guard-keeper-address.mjs
// Exit 0 prints only the derived address. Any mismatch / missing /
// malformed key prints an error (never the key) and exits 1.
//
// Verified 2026-11-30 (see guard-keeper-address.TEST-LOG.md in the same
// folder): known keccak vectors, privkey 1 -> 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf,
// and a throwaway key cross-checked against ethers' Wallet address in
// the local clone. The real keeper key was never used. Run from /tmp
// with no node_modules in scope to prove zero-dependency.

import { createECDH } from 'node:crypto';

// The Actions keeper is a FRESH, DISPOSABLE wallet created for
// GitHub Actions only — not the Codespaces keeper. Its address is
// supplied via the KEEPER_ADDRESS environment value; if it is unset
// or malformed, the guard fails closed for every key, by design.
const EXPECTED_KEEPER = (process.env.KEEPER_ADDRESS || '').toLowerCase();
if (!/^0x[0-9a-f]{40}$/.test(EXPECTED_KEEPER)) {
  console.error('ABORT: KEEPER_ADDRESS is not configured with a valid address');
  process.exit(1);
}

// ---- Keccak-f[1600] (Keccak-256: rate 136 bytes, suffix 0x01) ----
const MASK64 = (1n << 64n) - 1n;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
  0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
  0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
// r[x][y] rotation offsets, x = column 0..4, y = row 0..4.
const R = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];
const rotl64 = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64);

function keccakF1600(a) {
  for (let round = 0; round < 24; round++) {
    // Theta
    const c = new Array(5);
    for (let x = 0; x < 5; x++) c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
    const d = new Array(5);
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] ^= d[x];
    // Rho + Pi
    const b = new Array(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(a[x + 5 * y], R[x][y]);
      }
    }
    // Chi
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        a[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & b[((x + 2) % 5) + 5 * y]);
      }
    }
    // Iota
    a[0] ^= RC[round];
  }
}

function keccak256(input) {
  const rate = 136;
  const padded = Buffer.concat([Buffer.from(input), Buffer.from([0x01])]);
  const padLen = rate - (padded.length % rate);
  const block = Buffer.concat([padded, Buffer.alloc(padLen - 1), Buffer.from([0x80])]);
  const state = new Array(25).fill(0n);
  for (let off = 0; off < block.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      state[i] ^= block.readBigUInt64LE(off + i * 8);
    }
    keccakF1600(state);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(state[i] & MASK64, i * 8);
  return out;
}

// ---- Private key -> Ethereum address, no dependencies ----
function addressFromPrivateKey(hexKey) {
  const clean = hexKey.startsWith('0x') ? hexKey.slice(2) : hexKey;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error('KEEPER_PRIVATE_KEY must be 32 bytes (64 hex chars)');
  }
  const ecdh = createECDH('secp256k1');
  ecdh.setPrivateKey(Buffer.from(clean, 'hex'));
  // Uncompressed public key: 0x04 || X (32) || Y (32).
  const pub = ecdh.getPublicKey(null, 'uncompressed');
  const hash = keccak256(pub.subarray(1));
  return '0x' + hash.subarray(12).toString('hex');
}

const key = process.env.KEEPER_PRIVATE_KEY;
if (!key) {
  console.error('ABORT: KEEPER_PRIVATE_KEY is not configured');
  process.exit(1);
}
let derived;
try {
  derived = addressFromPrivateKey(key);
} catch (err) {
  console.error('ABORT: invalid keeper key:', err.message);
  process.exit(1);
}
if (derived.toLowerCase() !== EXPECTED_KEEPER.toLowerCase()) {
  console.error(`ABORT: keeper address mismatch (derived ${derived}, expected the verified keeper)`);
  process.exit(1);
}
console.log('keeper verified: ' + derived);
