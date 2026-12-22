import { blake2b } from '@noble/hashes/blake2b'
import nacl from 'tweetnacl'
import { concatBytes, hexToBytes, utf8ToBytes, zeroize } from '../encoding'

export const MAX_CONTACT_CIPHERTEXT_BYTES = 208
export const CRYPTO_BOX_SEAL_OVERHEAD = 48 // 32B ephemeral X25519 pk + 16B Poly1305 MAC
export const MAX_CONTACT_PLAINTEXT_BYTES = MAX_CONTACT_CIPHERTEXT_BYTES - CRYPTO_BOX_SEAL_OVERHEAD // 160B

// Notification routing bitmask flags per QKEEP_SPEC.md §5.1 / §6
export const NOTIFY_FLAG_NONE = 0
export const NOTIFY_FLAG_PRINCIPAL = 1 << 0
export const NOTIFY_FLAG_HEIR = 1 << 1

export interface ContactNotificationInput {
  principalTelegram?: string
  principalEmail?: string
  heirTelegram?: string
  heirEmail?: string
}

export interface CompactContactPayload {
  pt?: string
  pe?: string
  ht?: string
  he?: string
}

export interface EncodedContactSlot {
  bytes208: Uint8Array
  cipherLen: number
  notifyFlags: number
}

function deriveSealNonce(ephemeralPublicKey32: Uint8Array, recipientPublicKey32: Uint8Array): Uint8Array {
  return blake2b(concatBytes(ephemeralPublicKey32, recipientPublicKey32), { dkLen: 24 })
}

/**
 * Pure-JS implementation of libsodium `crypto_box_seal` (X25519 + XSalsa20-Poly1305,
 * nonce = BLAKE2b-192(ephemeral_pk || recipient_pk)).
 */
export function cryptoBoxSeal(plaintext: Uint8Array, recipientPublicKey32: Uint8Array): Uint8Array {
  if (recipientPublicKey32.byteLength !== 32) {
    throw new RangeError('recipientPublicKey32 must be 32 bytes')
  }
  const ephemeral = nacl.box.keyPair()
  try {
    const nonce24 = deriveSealNonce(ephemeral.publicKey, recipientPublicKey32)
    const boxed = nacl.box(plaintext, nonce24, recipientPublicKey32, ephemeral.secretKey)
    return concatBytes(ephemeral.publicKey, boxed)
  } finally {
    zeroize(ephemeral.secretKey)
  }
}

/**
 * Pure-JS implementation of libsodium `crypto_box_seal_open`.
 */
export function cryptoBoxSealOpen(
  sealed: Uint8Array,
  recipientPublicKey32: Uint8Array,
  recipientSecretKey32: Uint8Array,
): Uint8Array {
  if (recipientPublicKey32.byteLength !== 32 || recipientSecretKey32.byteLength !== 32) {
    throw new RangeError('X25519 recipient keys must be 32 bytes')
  }
  if (sealed.byteLength < CRYPTO_BOX_SEAL_OVERHEAD) {
    throw new RangeError('Sealed ciphertext shorter than 48-byte crypto_box_seal overhead')
  }
  const ephemeralPk = sealed.subarray(0, 32)
  const boxed = sealed.subarray(32)
  const nonce24 = deriveSealNonce(ephemeralPk, recipientPublicKey32)
  const opened = nacl.box.open(boxed, nonce24, ephemeralPk, recipientSecretKey32)
  if (!opened) {
    throw new Error('Failed to open crypto_box_seal payload')
  }
  return opened
}

/**
 * Packs optional principal/heir Telegram & email contact coordinates into a 208-byte
 * `SlowAnySizeArray<uint8, 208>` slot encrypted to the relayer's X25519 public key.
 * If no contact details or no relayer public key is supplied, returns an all-zero 208B buffer
 * with `cipherLen = 0`.
 */
export function encodeContactFieldsTo208(
  input: ContactNotificationInput,
  relayerX25519PubKeyHex?: string,
): EncodedContactSlot {
  const pt = input.principalTelegram?.trim() || undefined
  const pe = input.principalEmail?.trim() || undefined
  const ht = input.heirTelegram?.trim() || undefined
  const he = input.heirEmail?.trim() || undefined

  let notifyFlags = NOTIFY_FLAG_NONE
  if (pt || pe) notifyFlags |= NOTIFY_FLAG_PRINCIPAL
  if (ht || he) notifyFlags |= NOTIFY_FLAG_HEIR

  const bytes208 = new Uint8Array(MAX_CONTACT_CIPHERTEXT_BYTES)
  const cleanKeyHex = relayerX25519PubKeyHex?.trim() ?? ''

  if (notifyFlags === NOTIFY_FLAG_NONE || cleanKeyHex.length === 0) {
    return { bytes208, cipherLen: 0, notifyFlags: cleanKeyHex.length === 0 ? 0 : notifyFlags }
  }

  const pubKey32 = hexToBytes(cleanKeyHex)
  if (pubKey32.byteLength !== 32) {
    throw new Error('Relayer X25519 public key must be 32 bytes (64 hex chars)')
  }

  const payload: CompactContactPayload = {}
  if (pt) payload.pt = pt
  if (pe) payload.pe = pe
  if (ht) payload.ht = ht
  if (he) payload.he = he

  const plaintext = utf8ToBytes(JSON.stringify(payload))
  if (plaintext.byteLength > MAX_CONTACT_PLAINTEXT_BYTES) {
    throw new RangeError(
      `Contact details too long (${plaintext.byteLength}B > ${MAX_CONTACT_PLAINTEXT_BYTES}B max for 208B on-chain slot)`,
    )
  }

  const sealed = cryptoBoxSeal(plaintext, pubKey32)
  if (sealed.byteLength > MAX_CONTACT_CIPHERTEXT_BYTES) {
    throw new RangeError('Sealed contact ciphertext exceeds 208-byte contract limit')
  }

  bytes208.set(sealed, 0)
  return {
    bytes208,
    cipherLen: sealed.byteLength,
    notifyFlags,
  }
}
