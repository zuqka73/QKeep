// Generate a Qubic mainnet test account using the SAME library path as the extension
// (mirrors withDerivedSubSeed in src/lib/crypto/qubic-keys.ts)
import { randomFillSync } from 'node:crypto'
import { privateKeyFromSeed, identityFromPublicKey, SEED_LENGTH } from '@qubic-labs/core'
import { generatePublicKey } from '@qubic-labs/schnorrq'

// unbiased 55-char [a-z] seed, same rejection rule as the extension (234 = 26*9)
function randomSeed55() {
  const chars = []
  const batch = new Uint8Array(128)
  while (chars.length < SEED_LENGTH) {
    randomFillSync(batch)
    for (let i = 0; i < batch.length && chars.length < SEED_LENGTH; i++) {
      const b = batch[i]
      if (b < 234) chars.push(String.fromCharCode(97 + (b % 26)))
    }
  }
  return chars.join('')
}

const seed = randomSeed55()
const subSeed = await privateKeyFromSeed(seed, 0)
if (subSeed.byteLength !== 32) throw new Error('bad subseed length')
const publicKey = generatePublicKey(subSeed)
const identity = identityFromPublicKey(publicKey)

// determinism check: re-derive and compare
const subSeed2 = await privateKeyFromSeed(seed, 0)
const pub2 = generatePublicKey(subSeed2)
const id2 = identityFromPublicKey(pub2)
if (id2 !== identity) throw new Error('derivation not deterministic!')

console.log('SEED:', seed)
console.log('IDENTITY:', identity)
console.log('PUBKEY-HEX:', Buffer.from(publicKey).toString('hex'))
console.log('len-check:', seed.length, identity.length, /^[A-Z]{60}$/.test(identity) ? 'ADDR-FORMAT-OK' : 'ADDR-FORMAT-BAD')
