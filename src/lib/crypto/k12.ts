import { k12 } from '@qubic-labs/schnorrq'
import { utf8ToBytes } from '../encoding'

/**
 * Exact 16-byte ASCII domain separator from QKEEP_SPEC.md §4.4 and QKeep.h.
 */
export const QKEEP_HEIR_DOMAIN_TAG = 'QKEEP-HEIR-V1-01'
export const QKEEP_HEIR_DOMAIN_TAG_BYTES = utf8ToBytes(QKEEP_HEIR_DOMAIN_TAG)
export const QKEEP_HEIR_PREIMAGE_SIZE = 112
export const QKEEP_COMMIT_HASH_SIZE = 32
export const QKEEP_SALT_SIZE = 32

if (QKEEP_HEIR_DOMAIN_TAG_BYTES.byteLength !== 16) {
  throw new Error('QKEEP_HEIR_DOMAIN_TAG must be exactly 16 ASCII bytes')
}

/**
 * KangarooTwelve / KT128 (empty customization string) matching qubic/core qpi.K12().
 */
export function k12Hash(data: Uint8Array, dkLen = 32): Uint8Array {
  return k12(data, dkLen)
}

/**
 * Builds the exact 112-byte commit-reveal preimage matching QKEEP::HeirCommitPreimage:
 *   [0..15]   = "QKEEP-HEIR-V1-01" (16 ASCII bytes)
 *   [16..47]  = principalPublicKey32 (32 bytes, LE u64 x 4)
 *   [48..79]  = beneficiaryPublicKey32 (32 bytes, LE u64 x 4)
 *   [80..111] = salt32 (32 bytes)
 */
export function buildHeirCommitPreimage(
  principalPublicKey32: Uint8Array,
  beneficiaryPublicKey32: Uint8Array,
  salt32: Uint8Array,
): Uint8Array {
  if (principalPublicKey32.byteLength !== 32) {
    throw new RangeError(`principalPublicKey32 must be 32 bytes (got ${principalPublicKey32.byteLength})`)
  }
  if (beneficiaryPublicKey32.byteLength !== 32) {
    throw new RangeError(
      `beneficiaryPublicKey32 must be 32 bytes (got ${beneficiaryPublicKey32.byteLength})`,
    )
  }
  if (salt32.byteLength !== 32) {
    throw new RangeError(`salt32 must be 32 bytes (got ${salt32.byteLength})`)
  }

  const preimage = new Uint8Array(QKEEP_HEIR_PREIMAGE_SIZE)
  preimage.set(QKEEP_HEIR_DOMAIN_TAG_BYTES, 0)
  preimage.set(principalPublicKey32, 16)
  preimage.set(beneficiaryPublicKey32, 48)
  preimage.set(salt32, 80)
  return preimage
}

/**
 * Computes the 32-byte K12 heir commitment stored on-chain in VaultRecord.beneficiaryCommitHash.
 */
export function computeHeirCommitHash(
  principalPublicKey32: Uint8Array,
  beneficiaryPublicKey32: Uint8Array,
  salt32: Uint8Array,
): Uint8Array {
  const preimage = buildHeirCommitPreimage(principalPublicKey32, beneficiaryPublicKey32, salt32)
  return k12Hash(preimage, QKEEP_COMMIT_HASH_SIZE)
}

/**
 * Generates a cryptographically secure 32-byte commit-reveal salt.
 */
export function generateRandomSalt32(): Uint8Array {
  const salt = new Uint8Array(QKEEP_SALT_SIZE)
  crypto.getRandomValues(salt)
  return salt
}
