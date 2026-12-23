import { buildUnsignedTransaction } from '@qubic-labs/core'
import { k12Hash } from '../crypto/k12'
import {
  addressToPublicKey32,
  isNullPublicKey32,
  isValidQubicAddress,
  isValidQubicTxId,
  publicKey32ToIdentity,
  verifyRawMessageSignature,
} from '../crypto/qubic-keys'
import {
  base64ToBytes,
  bytesToHex,
  hexToBytes,
  readU16LE,
  readU32LE,
  readU64LE,
  utf8ToBytes,
  writeU16LE,
  writeU32LE,
  writeU64LE,
} from '../encoding'
import {
  MAX_CHALLENGE_EPOCHS,
  MAX_GRACE_EPOCHS,
  MAX_NUDGE_EPOCHS,
  MAX_VACATION_EPOCHS,
  MIN_CHALLENGE_EPOCHS,
  MIN_GRACE_EPOCHS,
  MIN_NUDGE_EPOCHS,
  QKEEP_MAX_EPOCH,
} from './constants'
import {
  type ArchivedTransactionRecord,
  type DecodedOffchainAnchor,
  OffchainAnchorFlags,
  OffchainAnchorOpcode,
  type OffchainAnchorOpcodeValue,
  QKEEP_OFFCHAIN_MAGIC,
  QKEEP_OFFCHAIN_WIRE_VERSION,
} from './offchain-types'

export const SIZEOF_OFFCHAIN_HEADER = 12
export const SIZEOF_OFFCHAIN_HEARTBEAT = 64
export const SIZEOF_OFFCHAIN_EXTEND_GRACE = 64
export const SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY = 56
export const SIZEOF_OFFCHAIN_CLAIM_INITIATE = 84
export const SIZEOF_OFFCHAIN_CLAIM_FINALIZE = 52
export const SIZEOF_OFFCHAIN_CANCEL_WITHDRAW = 20

export const QKEEP_KIT_CHECK_DOMAIN_TAG = 'QKEEP-KIT-CHK-V1'
const QKEEP_KIT_CHECK_TAG_BYTES = utf8ToBytes(QKEEP_KIT_CHECK_DOMAIN_TAG)

if (QKEEP_KIT_CHECK_TAG_BYTES.byteLength !== 16) {
  throw new Error('QKEEP_KIT_CHECK_DOMAIN_TAG must be 16 ASCII bytes')
}

export interface EncodeHeartbeatAnchorParams {
  beneficiaryCommitHash32: Uint8Array
  kitCheckTag4: Uint8Array
  vaultNonce: bigint
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  /** `0` for `OP_HEARTBEAT`; `1..26` (`MAX_VACATION_EPOCHS`) for `OP_EXTEND_GRACE`. */
  extraGraceEpochs?: number
  flags?: number
  anchorEpochHint: number
}

function assertNonZeroBytes32(buf: Uint8Array, name: string): void {
  if (buf.byteLength !== 32) {
    throw new RangeError(`${name} must be 32 bytes (got ${buf.byteLength})`)
  }
  if (isNullPublicKey32(buf)) {
    throw new RangeError(`${name} cannot be NULL_ID (all zeros)`)
  }
}

function assertBytesLength(buf: Uint8Array, expected: number, name: string): void {
  if (buf.byteLength !== expected) {
    throw new RangeError(`${name} must be ${expected} bytes (got ${buf.byteLength})`)
  }
}

function assertPositiveU64Nonce(vaultNonce: bigint): void {
  if (vaultNonce < 1n || vaultNonce > 0xffffffffffffffffn) {
    throw new RangeError(`vaultNonce must be 1..2^64-1 (got ${vaultNonce.toString()})`)
  }
}

function assertValidTimerBounds(graceEpochs: number, nudgeEpochs: number, challengeEpochs: number): void {
  if (
    !Number.isInteger(graceEpochs) ||
    graceEpochs < MIN_GRACE_EPOCHS ||
    graceEpochs > MAX_GRACE_EPOCHS
  ) {
    throw new RangeError(`graceEpochs must be ${MIN_GRACE_EPOCHS}..${MAX_GRACE_EPOCHS}`)
  }
  if (
    !Number.isInteger(nudgeEpochs) ||
    nudgeEpochs < MIN_NUDGE_EPOCHS ||
    nudgeEpochs > MAX_NUDGE_EPOCHS
  ) {
    throw new RangeError(`nudgeEpochs must be ${MIN_NUDGE_EPOCHS}..${MAX_NUDGE_EPOCHS}`)
  }
  if (
    !Number.isInteger(challengeEpochs) ||
    challengeEpochs < MIN_CHALLENGE_EPOCHS ||
    challengeEpochs > MAX_CHALLENGE_EPOCHS
  ) {
    throw new RangeError(`challengeEpochs must be ${MIN_CHALLENGE_EPOCHS}..${MAX_CHALLENGE_EPOCHS}`)
  }
}

function writeOffchainHeader(
  buf: Uint8Array,
  opcode: OffchainAnchorOpcodeValue,
  flags: number,
  anchorEpochHint: number,
): void {
  if (!Number.isInteger(flags) || (flags & ~OffchainAnchorFlags.HAS_KIT_PASSPHRASE) !== 0) {
    throw new RangeError(`Invalid off-chain header flags: ${flags}`)
  }
  if (
    !Number.isInteger(anchorEpochHint) ||
    anchorEpochHint < 0 ||
    anchorEpochHint > QKEEP_MAX_EPOCH
  ) {
    throw new RangeError(`anchorEpochHint must be 0..${QKEEP_MAX_EPOCH} (got ${anchorEpochHint})`)
  }
  writeU32LE(buf, 0, QKEEP_OFFCHAIN_MAGIC)
  buf[4] = QKEEP_OFFCHAIN_WIRE_VERSION
  buf[5] = opcode
  buf[6] = flags & 0xff
  buf[7] = 0
  writeU16LE(buf, 8, anchorEpochHint)
  writeU16LE(buf, 10, 0)
}

export function txIdToDigest32(txId: string): Uint8Array {
  const clean = txId.trim().toLowerCase()
  if (!isValidQubicTxId(clean)) {
    throw new Error('Invalid 60-character lowercase Qubic transaction ID')
  }
  const digest32 = addressToPublicKey32(clean.toUpperCase())
  if (isNullPublicKey32(digest32)) {
    throw new RangeError('Transaction digest cannot be all zeros')
  }
  return digest32
}

/**
 * Computes the 4-byte derived check tag `K12("QKEEP-KIT-CHK-V1" || commitHash32 || salt32, 4)`
 * anchored in heartbeats so clients can verify kit generation without exposing `salt32` on-chain.
 */
export function computeKitCheckTag4(commitHash32: Uint8Array, salt32: Uint8Array): Uint8Array {
  assertBytesLength(commitHash32, 32, 'commitHash32')
  assertBytesLength(salt32, 32, 'salt32')
  const preimage = new Uint8Array(80)
  preimage.set(QKEEP_KIT_CHECK_TAG_BYTES, 0)
  preimage.set(commitHash32, 16)
  preimage.set(salt32, 48)
  return k12Hash(preimage, 4)
}

export function encodeOffchainHeartbeatAnchor(params: EncodeHeartbeatAnchorParams): Uint8Array {
  assertNonZeroBytes32(params.beneficiaryCommitHash32, 'beneficiaryCommitHash32')
  assertBytesLength(params.kitCheckTag4, 4, 'kitCheckTag4')
  assertPositiveU64Nonce(params.vaultNonce)
  assertValidTimerBounds(params.graceEpochs, params.nudgeEpochs, params.challengeEpochs)
  if (params.extraGraceEpochs !== undefined && params.extraGraceEpochs !== 0) {
    throw new RangeError('OP_HEARTBEAT extraGraceEpochs must be 0 (use encodeOffchainExtendGraceAnchor)')
  }

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_HEARTBEAT)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.HEARTBEAT,
    params.flags ?? OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  buf.set(params.beneficiaryCommitHash32, 12)
  buf.set(params.kitCheckTag4, 44)
  writeU64LE(buf, 48, params.vaultNonce)
  writeU16LE(buf, 56, params.graceEpochs)
  writeU16LE(buf, 58, params.nudgeEpochs)
  writeU16LE(buf, 60, params.challengeEpochs)
  writeU16LE(buf, 62, 0)
  return buf
}

export function encodeOffchainExtendGraceAnchor(
  params: EncodeHeartbeatAnchorParams & { extraGraceEpochs: number },
): Uint8Array {
  assertNonZeroBytes32(params.beneficiaryCommitHash32, 'beneficiaryCommitHash32')
  assertBytesLength(params.kitCheckTag4, 4, 'kitCheckTag4')
  assertPositiveU64Nonce(params.vaultNonce)
  assertValidTimerBounds(params.graceEpochs, params.nudgeEpochs, params.challengeEpochs)
  if (
    !Number.isInteger(params.extraGraceEpochs) ||
    params.extraGraceEpochs < 1 ||
    params.extraGraceEpochs > MAX_VACATION_EPOCHS
  ) {
    throw new RangeError(`extraGraceEpochs must be 1..${MAX_VACATION_EPOCHS}`)
  }

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_EXTEND_GRACE)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.EXTEND_GRACE,
    params.flags ?? OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  buf.set(params.beneficiaryCommitHash32, 12)
  buf.set(params.kitCheckTag4, 44)
  writeU64LE(buf, 48, params.vaultNonce)
  writeU16LE(buf, 56, params.graceEpochs)
  writeU16LE(buf, 58, params.nudgeEpochs)
  writeU16LE(buf, 60, params.challengeEpochs)
  writeU16LE(buf, 62, params.extraGraceEpochs)
  return buf
}

export function encodeOffchainUpdateBeneficiaryAnchor(params: {
  newBeneficiaryCommitHash32: Uint8Array
  newKitCheckTag4: Uint8Array
  vaultNonce: bigint
  flags?: number
  anchorEpochHint: number
}): Uint8Array {
  assertNonZeroBytes32(params.newBeneficiaryCommitHash32, 'newBeneficiaryCommitHash32')
  assertBytesLength(params.newKitCheckTag4, 4, 'newKitCheckTag4')
  assertPositiveU64Nonce(params.vaultNonce)

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.UPDATE_BENEFICIARY,
    params.flags ?? OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  buf.set(params.newBeneficiaryCommitHash32, 12)
  buf.set(params.newKitCheckTag4, 44)
  writeU64LE(buf, 48, params.vaultNonce)
  return buf
}

export function encodeOffchainClaimInitiateAnchor(params: {
  beneficiaryPublicKey32: Uint8Array
  salt32: Uint8Array
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array {
  assertNonZeroBytes32(params.beneficiaryPublicKey32, 'beneficiaryPublicKey32')
  assertBytesLength(params.salt32, 32, 'salt32')
  assertPositiveU64Nonce(params.vaultNonce)

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_CLAIM_INITIATE)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.CLAIM_INITIATE,
    OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  buf.set(params.beneficiaryPublicKey32, 12)
  buf.set(params.salt32, 44)
  writeU64LE(buf, 76, params.vaultNonce)
  return buf
}

export function encodeOffchainClaimFinalizeAnchor(params: {
  claimInitiateTxId: string
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array {
  const digest32 = txIdToDigest32(params.claimInitiateTxId)
  assertPositiveU64Nonce(params.vaultNonce)

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_CLAIM_FINALIZE)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.CLAIM_FINALIZE,
    OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  buf.set(digest32, 12)
  writeU64LE(buf, 44, params.vaultNonce)
  return buf
}

export function encodeOffchainCancelWithdrawAnchor(params: {
  vaultNonce: bigint
  anchorEpochHint: number
}): Uint8Array {
  assertPositiveU64Nonce(params.vaultNonce)

  const buf = new Uint8Array(SIZEOF_OFFCHAIN_CANCEL_WITHDRAW)
  writeOffchainHeader(
    buf,
    OffchainAnchorOpcode.CANCEL_WITHDRAW,
    OffchainAnchorFlags.NONE,
    params.anchorEpochHint,
  )
  writeU64LE(buf, 12, params.vaultNonce)
  return buf
}

/**
 * Decodes a `"QKP1"` payload. Returns `null` (never throws) on non-QKeep bytes,
 * unknown magic, unsupported major wire version, truncated length, or out-of-range fields.
 */
export function tryDecodeOffchainAnchor(inputBytes: Uint8Array): DecodedOffchainAnchor | null {
  if (!(inputBytes instanceof Uint8Array) || inputBytes.byteLength < SIZEOF_OFFCHAIN_HEADER) {
    return null
  }
  const magic = readU32LE(inputBytes, 0)
  if (magic !== QKEEP_OFFCHAIN_MAGIC) {
    return null
  }
  const version = inputBytes[4] ?? 0
  if (version !== QKEEP_OFFCHAIN_WIRE_VERSION) {
    return null
  }
  const opcode = inputBytes[5] ?? 0
  const flags = inputBytes[6] ?? 0
  const anchorEpochHint = readU16LE(inputBytes, 8)
  if (anchorEpochHint > QKEEP_MAX_EPOCH) {
    return null
  }

  switch (opcode) {
    case OffchainAnchorOpcode.HEARTBEAT:
    case OffchainAnchorOpcode.EXTEND_GRACE: {
      if (inputBytes.byteLength !== SIZEOF_OFFCHAIN_HEARTBEAT) return null
      const beneficiaryCommitHash32 = inputBytes.slice(12, 44)
      if (isNullPublicKey32(beneficiaryCommitHash32)) return null
      const kitCheckTag4 = inputBytes.slice(44, 48)
      const vaultNonce = readU64LE(inputBytes, 48)
      if (vaultNonce < 1n) return null
      const graceEpochs = readU16LE(inputBytes, 56)
      const nudgeEpochs = readU16LE(inputBytes, 58)
      const challengeEpochs = readU16LE(inputBytes, 60)
      const extraGraceEpochs = readU16LE(inputBytes, 62)

      if (graceEpochs < MIN_GRACE_EPOCHS || graceEpochs > MAX_GRACE_EPOCHS) return null
      if (nudgeEpochs < MIN_NUDGE_EPOCHS || nudgeEpochs > MAX_NUDGE_EPOCHS) return null
      if (challengeEpochs < MIN_CHALLENGE_EPOCHS || challengeEpochs > MAX_CHALLENGE_EPOCHS) {
        return null
      }
      if (opcode === OffchainAnchorOpcode.HEARTBEAT && extraGraceEpochs !== 0) return null
      if (
        opcode === OffchainAnchorOpcode.EXTEND_GRACE &&
        (extraGraceEpochs < 1 || extraGraceEpochs > MAX_VACATION_EPOCHS)
      ) {
        return null
      }

      return {
        magic,
        version,
        opcode,
        flags,
        anchorEpochHint,
        beneficiaryCommitHash32,
        beneficiaryCommitHex: bytesToHex(beneficiaryCommitHash32, true),
        kitCheckTag4,
        kitCheckTagHex: bytesToHex(kitCheckTag4, true),
        vaultNonce,
        graceEpochs,
        nudgeEpochs,
        challengeEpochs,
        extraGraceEpochs,
      }
    }

    case OffchainAnchorOpcode.UPDATE_BENEFICIARY: {
      if (inputBytes.byteLength !== SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY) return null
      const newBeneficiaryCommitHash32 = inputBytes.slice(12, 44)
      if (isNullPublicKey32(newBeneficiaryCommitHash32)) return null
      const newKitCheckTag4 = inputBytes.slice(44, 48)
      const vaultNonce = readU64LE(inputBytes, 48)
      if (vaultNonce < 1n) return null

      return {
        magic,
        version,
        opcode,
        flags,
        anchorEpochHint,
        newBeneficiaryCommitHash32,
        newBeneficiaryCommitHex: bytesToHex(newBeneficiaryCommitHash32, true),
        newKitCheckTag4,
        newKitCheckTagHex: bytesToHex(newKitCheckTag4, true),
        vaultNonce,
      }
    }

    case OffchainAnchorOpcode.CLAIM_INITIATE: {
      if (inputBytes.byteLength !== SIZEOF_OFFCHAIN_CLAIM_INITIATE) return null
      const beneficiaryPublicKey32 = inputBytes.slice(12, 44)
      if (isNullPublicKey32(beneficiaryPublicKey32)) return null
      const salt32 = inputBytes.slice(44, 76)
      const vaultNonce = readU64LE(inputBytes, 76)
      if (vaultNonce < 1n) return null

      return {
        magic,
        version,
        opcode,
        flags,
        anchorEpochHint,
        beneficiaryPublicKey32,
        beneficiaryIdentity: publicKey32ToIdentity(beneficiaryPublicKey32),
        salt32,
        saltHex: bytesToHex(salt32, true),
        vaultNonce,
      }
    }

    case OffchainAnchorOpcode.CLAIM_FINALIZE: {
      if (inputBytes.byteLength !== SIZEOF_OFFCHAIN_CLAIM_FINALIZE) return null
      const claimInitiateTxDigest32 = inputBytes.slice(12, 44)
      if (isNullPublicKey32(claimInitiateTxDigest32)) return null
      const vaultNonce = readU64LE(inputBytes, 44)
      if (vaultNonce < 1n) return null

      return {
        magic,
        version,
        opcode,
        flags,
        anchorEpochHint,
        claimInitiateTxDigest32,
        claimInitiateTxId: publicKey32ToIdentity(claimInitiateTxDigest32, true),
        vaultNonce,
      }
    }

    case OffchainAnchorOpcode.CANCEL_WITHDRAW: {
      if (inputBytes.byteLength !== SIZEOF_OFFCHAIN_CANCEL_WITHDRAW) return null
      const vaultNonce = readU64LE(inputBytes, 12)
      if (vaultNonce < 1n) return null

      return {
        magic,
        version,
        opcode,
        flags,
        anchorEpochHint,
        vaultNonce,
      }
    }

    default:
      return null
  }
}

/**
 * Normalizes `inputData` string from either Archive Query V1 (Base64) or Bob JSON-RPC (Hex).
 */
export function decodeRpcInputData(rawInputData: string, declaredInputSize: number): Uint8Array {
  const trimmed = (rawInputData ?? '').trim()
  if (!trimmed || declaredInputSize < 0) {
    return new Uint8Array(0)
  }

  const cleanNo0x = trimmed.replace(/^0x/i, '')
  const isHexChars = cleanNo0x.length > 0 && cleanNo0x.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(cleanNo0x)

  if (declaredInputSize > 0) {
    if (isHexChars && cleanNo0x.length === declaredInputSize * 2) {
      return hexToBytes(cleanNo0x)
    }
    try {
      const decoded = base64ToBytes(trimmed)
      return decoded.byteLength === declaredInputSize ? decoded : new Uint8Array(0)
    } catch {
      return new Uint8Array(0)
    }
  }

  // Fallback when endpoint omitted inputSize (`0`) while supplying non-empty inputData
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed) && cleanNo0x.length % 2 === 0) {
    return hexToBytes(cleanNo0x)
  }
  try {
    return base64ToBytes(trimmed)
  } catch {
    return isHexChars ? hexToBytes(cleanNo0x) : new Uint8Array(0)
  }
}

/**
 * Decodes a 64-byte SchnorrQ signature from either 128-char Hex (Bob) or 88-char Base64 (Query V1).
 */
export function decodeRpcSignature64(rawSignature: string | null | undefined): Uint8Array | null {
  const trimmed = (rawSignature ?? '').trim()
  if (!trimmed) return null
  const cleanNo0x = trimmed.replace(/^0x/i, '')
  if (cleanNo0x.length === 128 && /^[0-9a-fA-F]{128}$/.test(cleanNo0x)) {
    return hexToBytes(cleanNo0x)
  }
  try {
    const decoded = base64ToBytes(trimmed)
    return decoded.byteLength === 64 ? decoded : null
  } catch {
    return null
  }
}

/**
 * Reconstructs the 80B unsigned Qubic transaction header + payload from an
 * `ArchivedTransactionRecord` and verifies `record.signature64` with FourQ `SchnorrQ`.
 * Returns `true` if valid, `false` if invalid/malformed, or `null` if signature was omitted.
 */
export function verifyArchivedTxSignature(record: ArchivedTransactionRecord): boolean | null {
  if (!record.signature64 || record.signature64.byteLength === 0) {
    return null
  }
  if (record.signature64.byteLength !== 64) {
    return false
  }
  if (!isValidQubicAddress(record.source) || !isValidQubicAddress(record.destination)) {
    return false
  }
  if (record.inputSize !== record.inputBytes.byteLength) {
    return false
  }
  try {
    const sourcePublicKey32 = addressToPublicKey32(record.source)
    const destinationPublicKey32 = addressToPublicKey32(record.destination)
    const unsignedTx = buildUnsignedTransaction({
      sourcePublicKey32,
      destinationPublicKey32,
      amount: record.amountQu,
      tick: record.tickNumber,
      inputType: record.inputType,
      inputBytes: record.inputBytes,
    })
    return verifyRawMessageSignature(sourcePublicKey32, unsignedTx, record.signature64)
  } catch {
    return false
  }
}
