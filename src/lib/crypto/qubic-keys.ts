import {
  buildSignedTransaction,
  buildUnsignedTransaction,
  identityFromPublicKey,
  privateKeyFromSeed,
  publicKeyFromIdentity,
  SEED_LENGTH,
  transactionDigest,
  transactionId,
  verifyIdentity,
} from '@qubic-labs/core'
import { generatePublicKey, sign as schnorrqSign, verify as schnorrqVerify } from '@qubic-labs/schnorrq'
import { hexToBytes, writeU64LE, zeroize } from '../encoding'
import { k12Hash } from './k12'

export type SeedKind = 'qubic55' | 'hex64'

export interface ValidatedSeedInput {
  normalized: string
  kind: SeedKind
}

export interface DerivedQubicAccount {
  identity: string
  publicKey32: Uint8Array
  seedKind: SeedKind
}

export interface SignQubicTxParams {
  seedInput: string
  destinationPublicKey32: Uint8Array
  amount: bigint
  tick: number
  inputType: number
  inputBytes: Uint8Array
}

export interface SignedQubicTxResult {
  signedTx: Uint8Array
  unsignedTx: Uint8Array
  txId: string
  digest32: Uint8Array
  sourceIdentity: string
  sourcePublicKey32: Uint8Array
  tick: number
}

const QUBIC55_REGEX = /^[a-z]{55}$/
const HEX64_REGEX = /^(?:0x)?[0-9a-fA-F]{64}$/
const UPPERCASE_IDENTITY_REGEX = /^[A-Z]{60}$/
const LOWERCASE_DIGEST_REGEX = /^[a-z]{60}$/

/**
 * Validates and normalizes either:
 *  - a canonical 55-character lowercase Qubic seed (`[a-z]{55}`), OR
 *  - a raw 64-hex-character (32-byte) Qubic subseed (`[0-9a-fA-F]{64}`, optional `0x` prefix).
 */
export function parseAndValidateSeedInput(rawInput: string): ValidatedSeedInput {
  const trimmed = rawInput.trim()
  if (QUBIC55_REGEX.test(trimmed)) {
    return { normalized: trimmed, kind: 'qubic55' }
  }
  if (HEX64_REGEX.test(trimmed)) {
    const cleanHex = trimmed.replace(/^0x/i, '').toLowerCase()
    return { normalized: cleanHex, kind: 'hex64' }
  }
  throw new Error(
    'Invalid Qubic seed: expected either 64 hex characters (32-byte raw seed) or 55 lowercase letters (a-z)',
  )
}

/**
 * Generates an unbiased random 55-character lowercase `[a-z]{55}` Qubic seed.
 */
export function generateRandomQubicSeed55(): string {
  const chars: string[] = []
  const batch = new Uint8Array(128)
  // 234 = 26 * 9 avoids modulo bias over 0..255
  while (chars.length < SEED_LENGTH) {
    crypto.getRandomValues(batch)
    for (let i = 0; i < batch.length && chars.length < SEED_LENGTH; i++) {
      const b = batch[i]!
      if (b < 234) {
        chars.push(String.fromCharCode(97 + (b % 26)))
      }
    }
  }
  zeroize(batch)
  return chars.join('')
}

/**
 * Derives the 32-byte SchnorrQ subseed in memory, executes `fn`, and zeroizes
 * the 32-byte subseed buffer unconditionally in `finally`.
 */
export async function withDerivedSubSeed<T>(
  rawSeedInput: string,
  fn: (
    subSeed32: Uint8Array,
    publicKey32: Uint8Array,
    identity: string,
    seedKind: SeedKind,
  ) => Promise<T> | T,
): Promise<T> {
  const { normalized, kind } = parseAndValidateSeedInput(rawSeedInput)
  const subSeed32 =
    kind === 'qubic55' ? await privateKeyFromSeed(normalized, 0) : hexToBytes(normalized)

  try {
    if (subSeed32.byteLength !== 32) {
      throw new Error('Derived subseed must be 32 bytes')
    }
    const publicKey32 = generatePublicKey(subSeed32)
    const identity = identityFromPublicKey(publicKey32)
    return await fn(subSeed32, publicKey32, identity, kind)
  } finally {
    zeroize(subSeed32)
  }
}

/**
 * Derives the Qubic 60-character uppercase identity and 32-byte public key from
 * either a 55-char Qubic seed or a 64-hex raw subseed, zeroizing the subseed immediately.
 */
export async function deriveAccountFromSeedInput(rawSeedInput: string): Promise<DerivedQubicAccount> {
  return withDerivedSubSeed(rawSeedInput, (_subSeed32, publicKey32, identity, seedKind) => ({
    identity,
    publicKey32: new Uint8Array(publicKey32),
    seedKind,
  }))
}

/**
 * Validates a 60-character uppercase Qubic address including its 18-bit K12 4-char checksum.
 */
export function isValidQubicAddress(address: string): boolean {
  const clean = address.trim()
  if (!UPPERCASE_IDENTITY_REGEX.test(clean)) {
    return false
  }
  return verifyIdentity(clean)
}

/**
 * Validates a 60-character lowercase Qubic transaction ID / human-readable digest.
 */
export function isValidQubicTxId(txId: string): boolean {
  const clean = txId.trim()
  if (!LOWERCASE_DIGEST_REGEX.test(clean)) {
    return false
  }
  return verifyIdentity(clean)
}

/**
 * Converts a validated 60-char uppercase Qubic address into its 32-byte public key (`id`).
 */
export function addressToPublicKey32(address: string): Uint8Array {
  const clean = address.trim()
  if (!UPPERCASE_IDENTITY_REGEX.test(clean)) {
    throw new Error('Qubic address must be 60 uppercase A-Z characters')
  }
  return publicKeyFromIdentity(clean)
}

/**
 * Formats a 32-byte Qubic `id` / digest as a 60-char uppercase address (or lowercase txId).
 */
export function publicKey32ToIdentity(bytes32: Uint8Array, lowerCase = false): string {
  return identityFromPublicKey(bytes32, { lowerCase })
}

export function isNullPublicKey32(bytes32: Uint8Array): boolean {
  if (bytes32.byteLength !== 32) return false
  let acc = 0
  for (let i = 0; i < 32; i++) {
    acc |= bytes32[i]!
  }
  return acc === 0
}

/**
 * Encodes a Qubic smart-contract index (e.g. `30` for QKeep on local testnet, `4` for QUtil)
 * into its 32-byte destination `id(contractIndex, 0, 0, 0)` per qubic/core routing rules.
 */
export function contractIndexToPublicKey32(contractIndex: number): Uint8Array {
  if (!Number.isSafeInteger(contractIndex) || contractIndex < 1 || contractIndex > 0xffffffff) {
    throw new RangeError(`Invalid Qubic contract index: ${contractIndex}`)
  }
  const dest = new Uint8Array(32)
  writeU64LE(dest, 0, BigInt(contractIndex))
  return dest
}

export function contractIndexToIdentity(contractIndex: number): string {
  return identityFromPublicKey(contractIndexToPublicKey32(contractIndex))
}

/**
 * Signs an arbitrary message byte buffer with SchnorrQ + K12(message, 32), matching
 * `QubicCrypt.Sign(seed, message)` on Qubic network packets.
 */
export async function signRawMessageWithSeed(
  seedInput: string,
  messageBytes: Uint8Array,
): Promise<{ signature64: Uint8Array; publicKey32: Uint8Array; identity: string }> {
  const digest32 = k12Hash(messageBytes, 32)
  return withDerivedSubSeed(seedInput, (subSeed32, publicKey32, identity) => {
    const signature64 = schnorrqSign(subSeed32, publicKey32, digest32)
    return {
      signature64,
      publicKey32: new Uint8Array(publicKey32),
      identity,
    }
  })
}

/**
 * Verifies a 64-byte Qubic SchnorrQ signature over `K12(messageBytes, 32)`.
 */
export function verifyRawMessageSignature(
  publicKey32: Uint8Array,
  messageBytes: Uint8Array,
  signature64: Uint8Array,
): boolean {
  if (publicKey32.byteLength !== 32 || signature64.byteLength !== 64) {
    return false
  }
  const digest32 = k12Hash(messageBytes, 32)
  return schnorrqVerify(publicKey32, digest32, signature64) === 1
}

/**
 * Builds and signs a Qubic transaction (80B header + payload + 64B SchnorrQ signature)
 * using `@qubic-labs/core`, zeroizing the derived 32-byte subseed immediately after signing.
 */
export async function buildAndSignQubicTransaction(
  params: SignQubicTxParams,
): Promise<SignedQubicTxResult> {
  return withDerivedSubSeed(params.seedInput, async (subSeed32, sourcePublicKey32, sourceIdentity) => {
    const txParams = {
      sourcePublicKey32,
      destinationPublicKey32: params.destinationPublicKey32,
      amount: params.amount,
      tick: params.tick,
      inputType: params.inputType,
      inputBytes: params.inputBytes,
    }
    const unsignedTx = buildUnsignedTransaction(txParams)
    const signedTx = await buildSignedTransaction(txParams, subSeed32)
    const digest32 = await transactionDigest(signedTx)
    const txId = await transactionId(signedTx)
    return {
      signedTx,
      unsignedTx,
      txId,
      digest32,
      sourceIdentity,
      sourcePublicKey32: new Uint8Array(sourcePublicKey32),
      tick: params.tick,
    }
  })
}
