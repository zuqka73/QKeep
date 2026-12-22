import { MAX_CONTACT_CIPHERTEXT_BYTES } from '../crypto/contact-seal'
import { isNullPublicKey32, publicKey32ToIdentity } from '../crypto/qubic-keys'
import {
  bytesToHex,
  readI64LE,
  readU16LE,
  readU32LE,
  readU64LE,
  writeU16LE,
  writeU32LE,
} from '../encoding'
import {
  MAX_CHALLENGE_EPOCHS,
  MAX_GRACE_EPOCHS,
  MAX_NUDGE_EPOCHS,
  MAX_VACATION_EPOCHS,
  MIN_CHALLENGE_EPOCHS,
  MIN_GRACE_EPOCHS,
  MIN_NUDGE_EPOCHS,
  QKEEP_SYSTEM_HOOK_INITIALIZE,
  type VaultStateCode,
} from './constants'

// Exact C++ sizeof constants verified via WireLayoutPins_V02SaltFields (v0.2)
export const SIZEOF_CREATE_VAULT_INPUT = 496
export const SIZEOF_DEPOSIT_INPUT = 0 // empty struct (contract_exec.h zero-fills 1B)
export const SIZEOF_HEARTBEAT_INPUT = 0 // empty struct (contract_exec.h zero-fills 1B)
export const SIZEOF_EXTEND_GRACE_INPUT = 2
export const SIZEOF_UPDATE_BENEFICIARY_INPUT = 488
export const SIZEOF_TRIGGER_NUDGE_INPUT = 32
export const SIZEOF_INITIATE_CLAIM_INPUT = 96
export const SIZEOF_FINALIZE_CLAIM_INPUT = 32
export const SIZEOF_CANCEL_AND_WITHDRAW_INPUT = 0 // empty struct

export const SIZEOF_GET_VAULT_INPUT = 32
export const SIZEOF_GET_VAULT_OUTPUT = 160
export const SIZEOF_GET_VAULT_CONTACT_BLOBS_INPUT = 32
export const SIZEOF_GET_VAULT_CONTACT_BLOBS_OUTPUT = 422
export const SIZEOF_GET_PROTOCOL_STATS_INPUT = 0
export const SIZEOF_GET_PROTOCOL_STATS_OUTPUT = 56
export const SIZEOF_GET_HEIR_COMMITMENT_INPUT = 32
export const SIZEOF_GET_HEIR_COMMITMENT_OUTPUT_V01 = 112
export const SIZEOF_GET_HEIR_COMMITMENT_OUTPUT = 184

export interface CreateVaultInputParams {
  beneficiaryCommitHash32: Uint8Array
  salt32: Uint8Array
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  notifyFlags?: number
  primaryCipherLen?: number
  backupCipherLen?: number
  relayerKeyEpoch?: number
  primaryEncryptedContact208?: Uint8Array
  backupEncryptedContact208?: Uint8Array
}

export interface UpdateBeneficiaryInputParams {
  newBeneficiaryCommitHash32: Uint8Array
  newSalt32: Uint8Array
  updateContactBlobs?: boolean
  notifyFlags?: number
  primaryCipherLen?: number
  backupCipherLen?: number
  relayerKeyEpoch?: number
  primaryEncryptedContact208?: Uint8Array
  backupEncryptedContact208?: Uint8Array
}

export interface InitiateClaimInputParams {
  principalPublicKey32: Uint8Array
  beneficiaryPublicKey32: Uint8Array
  salt32: Uint8Array
}

export interface DecodedVaultView {
  found: boolean
  state: VaultStateCode
  vaultNonce: bigint
  balanceQu: bigint
  createdEpoch: number
  lastHeartbeatEpoch: number
  graceEpochs: number
  extraGraceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  effectiveGraceDeadlineEpoch: number
  claimOpenEpoch: number
  claimFinalizeEpoch: number
  nudgeCount: number
  lastNudgeEpoch: number
  lastNudgeTick: number
  activeBeneficiaryCommitHash32: Uint8Array
  activeBeneficiaryCommitHex: string
  pendingBeneficiaryCommitHash32: Uint8Array
  pendingBeneficiaryCommitHex: string
  hasPendingBeneficiary: boolean
  pendingBeneficiaryActivationEpoch: number
  revealedBeneficiary32: Uint8Array
  revealedBeneficiaryIdentity: string | null
}

export interface DecodedVaultContactBlobs {
  found: boolean
  notifyFlags: number
  primaryCipherLen: number
  backupCipherLen: number
  relayerKeyEpoch: number
  primaryEncryptedContact: Uint8Array
  backupEncryptedContact: Uint8Array
}

export interface DecodedProtocolStats {
  launchEpoch: number
  currentEpoch: number
  currentPerVaultCapQu: bigint
  activeVaultCount: bigint
  totalLockedQu: bigint
  totalClaimedQu: bigint
  totalDividendsDistributedQu: bigint
  accumulatedFeeRemainderQu: bigint
}

export interface DecodedHeirCommitment {
  found: boolean
  state: VaultStateCode
  activeBeneficiaryCommitHash32: Uint8Array
  activeBeneficiaryCommitHex: string
  pendingBeneficiaryCommitHash32: Uint8Array
  pendingBeneficiaryCommitHex: string
  pendingBeneficiaryActivationEpoch: number
  revealedBeneficiary32: Uint8Array
  revealedBeneficiaryIdentity: string | null
  salt32: Uint8Array
  pendingSalt32: Uint8Array
  saltHex: string
  pendingSaltHex: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
}

function assertBytes32(buf: Uint8Array, name: string): void {
  if (buf.byteLength !== 32) {
    throw new RangeError(`${name} must be 32 bytes (got ${buf.byteLength})`)
  }
  if (isNullPublicKey32(buf)) {
    throw new Error(`${name} cannot be NULL_ID (all zeros)`)
  }
}

function assertSalt32(buf: Uint8Array, name: string): void {
  if (buf.byteLength !== 32) {
    throw new RangeError(`${name} must be 32 bytes (got ${buf.byteLength})`)
  }
}

function copyContactBlob(blob: Uint8Array | undefined, cipherLen: number, name: string): Uint8Array {
  if (!Number.isInteger(cipherLen) || cipherLen < 0 || cipherLen > MAX_CONTACT_CIPHERTEXT_BYTES) {
    throw new RangeError(`${name} cipherLen must be 0..${MAX_CONTACT_CIPHERTEXT_BYTES}`)
  }
  const out = new Uint8Array(MAX_CONTACT_CIPHERTEXT_BYTES)
  if (blob) {
    if (blob.byteLength > MAX_CONTACT_CIPHERTEXT_BYTES) {
      throw new RangeError(`${name} exceeds ${MAX_CONTACT_CIPHERTEXT_BYTES} bytes`)
    }
    out.set(blob, 0)
  }
  return out
}

/**
 * Procedure 1 — `QKEEP::createVault_input` (496 bytes exact, 8-byte aligned, v0.2):
 *   0..31    beneficiaryCommitHash (32B)
 *   32..63   salt32 (32B)
 *   64..65   graceEpochs (u16 LE)
 *   66..67   nudgeEpochs (u16 LE)
 *   68..69   challengeEpochs (u16 LE)
 *   70       notifyFlags (u8)
 *   71       primaryCipherLen (u8)
 *   72       backupCipherLen (u8)
 *   73       [1B C++ alignment pad = 0]
 *   74..75   relayerKeyEpoch (u16 LE)
 *   76..283  primaryEncryptedContact (208B)
 *   284..491 backupEncryptedContact (208B)
 *   492..495 [4B C++ tail alignment pad = 0]
 */
export function encodeCreateVaultInput(params: CreateVaultInputParams): Uint8Array {
  assertBytes32(params.beneficiaryCommitHash32, 'beneficiaryCommitHash32')
  assertSalt32(params.salt32, 'salt32')
  if (params.graceEpochs < MIN_GRACE_EPOCHS || params.graceEpochs > MAX_GRACE_EPOCHS) {
    throw new RangeError(`graceEpochs must be ${MIN_GRACE_EPOCHS}..${MAX_GRACE_EPOCHS}`)
  }
  if (params.nudgeEpochs < MIN_NUDGE_EPOCHS || params.nudgeEpochs > MAX_NUDGE_EPOCHS) {
    throw new RangeError(`nudgeEpochs must be ${MIN_NUDGE_EPOCHS}..${MAX_NUDGE_EPOCHS}`)
  }
  if (
    params.challengeEpochs < MIN_CHALLENGE_EPOCHS ||
    params.challengeEpochs > MAX_CHALLENGE_EPOCHS
  ) {
    throw new RangeError(`challengeEpochs must be ${MIN_CHALLENGE_EPOCHS}..${MAX_CHALLENGE_EPOCHS}`)
  }

  const notifyFlags = params.notifyFlags ?? 0
  const primaryCipherLen = params.primaryCipherLen ?? 0
  const backupCipherLen = params.backupCipherLen ?? 0
  const relayerKeyEpoch = params.relayerKeyEpoch ?? 0
  const primaryBlob = copyContactBlob(
    params.primaryEncryptedContact208,
    primaryCipherLen,
    'primaryEncryptedContact',
  )
  const backupBlob = copyContactBlob(
    params.backupEncryptedContact208,
    backupCipherLen,
    'backupEncryptedContact',
  )

  const buf = new Uint8Array(SIZEOF_CREATE_VAULT_INPUT)
  buf.set(params.beneficiaryCommitHash32, 0)
  buf.set(params.salt32, 32)
  writeU16LE(buf, 64, params.graceEpochs)
  writeU16LE(buf, 66, params.nudgeEpochs)
  writeU16LE(buf, 68, params.challengeEpochs)
  buf[70] = notifyFlags & 0xff
  buf[71] = primaryCipherLen & 0xff
  buf[72] = backupCipherLen & 0xff
  // buf[73] = 0 (1-byte padding before uint16 relayerKeyEpoch)
  writeU16LE(buf, 74, relayerKeyEpoch)
  buf.set(primaryBlob, 76)
  buf.set(backupBlob, 284)
  // buf[492..495] = 0 (4-byte tail alignment padding)
  return buf
}

/**
 * Procedure 2 — `QKEEP::deposit_input` (empty struct; Qu deposit carried in tx.amount).
 */
export function encodeDepositInput(): Uint8Array {
  return new Uint8Array(SIZEOF_DEPOSIT_INPUT)
}

/**
 * Procedure 3 — `QKEEP::heartbeat_input` (empty struct; feeless tx.amount = 0n).
 */
export function encodeHeartbeatInput(): Uint8Array {
  return new Uint8Array(SIZEOF_HEARTBEAT_INPUT)
}

/**
 * Procedure 4 — `QKEEP::extendGrace_input` (2 bytes: uint16 extraEpochs LE).
 */
export function encodeExtendGraceInput(extraEpochs: number): Uint8Array {
  if (!Number.isInteger(extraEpochs) || extraEpochs < 1 || extraEpochs > MAX_VACATION_EPOCHS) {
    throw new RangeError(`extraEpochs must be 1..${MAX_VACATION_EPOCHS}`)
  }
  const buf = new Uint8Array(SIZEOF_EXTEND_GRACE_INPUT)
  writeU16LE(buf, 0, extraEpochs)
  return buf
}

/**
 * Procedure 5 — `QKEEP::updateBeneficiary_input` (488 bytes exact, 8-byte aligned, v0.2):
 *   0..31    newBeneficiaryCommitHash (32B)
 *   32..63   newSalt32 (32B)
 *   64       updateContactBlobs (bit / 1B: 0 or 1)
 *   65       notifyFlags (u8)
 *   66       primaryCipherLen (u8)
 *   67       backupCipherLen (u8)
 *   68..69   relayerKeyEpoch (u16 LE)
 *   70..277  primaryEncryptedContact (208B)
 *   278..485 backupEncryptedContact (208B)
 *   486..487 [2B C++ tail alignment pad = 0]
 */
export function encodeUpdateBeneficiaryInput(params: UpdateBeneficiaryInputParams): Uint8Array {
  assertBytes32(params.newBeneficiaryCommitHash32, 'newBeneficiaryCommitHash32')
  assertSalt32(params.newSalt32, 'newSalt32')
  const updateBlobs = Boolean(params.updateContactBlobs)
  const notifyFlags = params.notifyFlags ?? 0
  const primaryCipherLen = params.primaryCipherLen ?? 0
  const backupCipherLen = params.backupCipherLen ?? 0
  const relayerKeyEpoch = params.relayerKeyEpoch ?? 0

  const primaryBlob = copyContactBlob(
    params.primaryEncryptedContact208,
    primaryCipherLen,
    'primaryEncryptedContact',
  )
  const backupBlob = copyContactBlob(
    params.backupEncryptedContact208,
    backupCipherLen,
    'backupEncryptedContact',
  )

  const buf = new Uint8Array(SIZEOF_UPDATE_BENEFICIARY_INPUT)
  buf.set(params.newBeneficiaryCommitHash32, 0)
  buf.set(params.newSalt32, 32)
  buf[64] = updateBlobs ? 1 : 0
  buf[65] = notifyFlags & 0xff
  buf[66] = primaryCipherLen & 0xff
  buf[67] = backupCipherLen & 0xff
  writeU16LE(buf, 68, relayerKeyEpoch)
  buf.set(primaryBlob, 70)
  buf.set(backupBlob, 278)
  // buf[486..487] = 0 (2-byte tail alignment padding)
  return buf
}

/**
 * Procedure 6 — `QKEEP::triggerNudge_input` (32 bytes: id principal).
 */
export function encodeTriggerNudgeInput(principalPublicKey32: Uint8Array): Uint8Array {
  assertBytes32(principalPublicKey32, 'principalPublicKey32')
  const buf = new Uint8Array(SIZEOF_TRIGGER_NUDGE_INPUT)
  buf.set(principalPublicKey32, 0)
  return buf
}

/**
 * Procedure 7 — `QKEEP::initiateClaim_input` (96 bytes):
 *   0..31  principal (32B)
 *   32..63 beneficiaryId (32B)
 *   64..95 salt (32B)
 */
export function encodeInitiateClaimInput(params: InitiateClaimInputParams): Uint8Array {
  assertBytes32(params.principalPublicKey32, 'principalPublicKey32')
  assertBytes32(params.beneficiaryPublicKey32, 'beneficiaryPublicKey32')
  if (params.salt32.byteLength !== 32) {
    throw new RangeError(`salt32 must be 32 bytes (got ${params.salt32.byteLength})`)
  }
  const buf = new Uint8Array(SIZEOF_INITIATE_CLAIM_INPUT)
  buf.set(params.principalPublicKey32, 0)
  buf.set(params.beneficiaryPublicKey32, 32)
  buf.set(params.salt32, 64)
  return buf
}

/**
 * Procedure 8 — `QKEEP::finalizeClaim_input` (32 bytes: id principal).
 */
export function encodeFinalizeClaimInput(principalPublicKey32: Uint8Array): Uint8Array {
  assertBytes32(principalPublicKey32, 'principalPublicKey32')
  const buf = new Uint8Array(SIZEOF_FINALIZE_CLAIM_INPUT)
  buf.set(principalPublicKey32, 0)
  return buf
}

/**
 * Procedure 9 — `QKEEP::cancelAndWithdraw_input` (empty struct; feeless tx.amount = 0n).
 */
export function encodeCancelAndWithdrawInput(): Uint8Array {
  return new Uint8Array(SIZEOF_CANCEL_AND_WITHDRAW_INPUT)
}

/**
 * QPI `INITIALIZE()` lifecycle descriptor (`QKeep.h` lines 1405-1414).
 * On Qubic, `INITIALIZE()` is a system hook executed automatically by `qubic/core` at the
 * contract's construction epoch (0-byte input; not registered as a user `inputType`).
 * To seed QKeep's execution/OC fee reserve on-chain after genesis, users invoke
 * `QUtil.BurnQubicForContract(contractIndex)` encoded via `encodeQUtilBurnForContractInput`.
 */
export function describeInitializeHook() {
  return {
    hook: QKEEP_SYSTEM_HOOK_INITIALIZE,
    userCallable: false as const,
    inputBytes: new Uint8Array(0),
    note: 'Executed automatically by qubic/core when system.epoch == constructionEpoch.',
  }
}

/**
 * `QUtil::BurnQubicForContract_input` (contractIndex = 4, procedure = 8):
 * 4-byte uint32 LE `contractIndexBurnedFor` (amount carried in tx.amount).
 */
export function encodeQUtilBurnForContractInput(targetContractIndex: number): Uint8Array {
  const buf = new Uint8Array(4)
  writeU32LE(buf, 0, targetContractIndex)
  return buf
}

// ---------------------------------------------------------------------------
// Read-only PUBLIC_FUNCTION codecs (Function IDs 1..4)
// ---------------------------------------------------------------------------

export function encodePrincipalQueryInput(principalPublicKey32: Uint8Array): Uint8Array {
  if (principalPublicKey32.byteLength !== 32) {
    throw new RangeError('principalPublicKey32 must be 32 bytes')
  }
  return new Uint8Array(principalPublicKey32)
}

export function encodeGetProtocolStatsInput(): Uint8Array {
  return new Uint8Array(SIZEOF_GET_PROTOCOL_STATS_INPUT)
}

/**
 * Decodes `QKEEP::getVault_output` (160 bytes exact, g++ offset-verified).
 */
export function decodeGetVaultOutput(bytes: Uint8Array): DecodedVaultView {
  if (bytes.byteLength < SIZEOF_GET_VAULT_OUTPUT) {
    throw new RangeError(
      `getVault_output too short: expected ${SIZEOF_GET_VAULT_OUTPUT}B, got ${bytes.byteLength}B`,
    )
  }

  const found = bytes[0] === 1
  const state = (bytes[1] ?? 0) as VaultStateCode
  const vaultNonce = readU64LE(bytes, 8)
  const balanceQu = readI64LE(bytes, 16)
  const createdEpoch = readU16LE(bytes, 24)
  const lastHeartbeatEpoch = readU16LE(bytes, 26)
  const graceEpochs = readU16LE(bytes, 28)
  const extraGraceEpochs = readU16LE(bytes, 30)
  const nudgeEpochs = readU16LE(bytes, 32)
  const challengeEpochs = readU16LE(bytes, 34)
  const effectiveGraceDeadlineEpoch = readU16LE(bytes, 36)
  const claimOpenEpoch = readU16LE(bytes, 38)
  const claimFinalizeEpoch = readU16LE(bytes, 40)
  const nudgeCount = bytes[42] ?? 0
  const lastNudgeEpoch = readU16LE(bytes, 44)
  const lastNudgeTick = readU32LE(bytes, 48)
  const activeBeneficiaryCommitHash32 = bytes.slice(56, 88)
  const pendingBeneficiaryCommitHash32 = bytes.slice(88, 120)
  const pendingBeneficiaryActivationEpoch = readU16LE(bytes, 120)
  const revealedBeneficiary32 = bytes.slice(128, 160)

  const hasPendingBeneficiary =
    pendingBeneficiaryActivationEpoch !== 0 && !isNullPublicKey32(pendingBeneficiaryCommitHash32)
  const revealedBeneficiaryIdentity = isNullPublicKey32(revealedBeneficiary32)
    ? null
    : publicKey32ToIdentity(revealedBeneficiary32)

  return {
    found,
    state,
    vaultNonce,
    balanceQu,
    createdEpoch,
    lastHeartbeatEpoch,
    graceEpochs,
    extraGraceEpochs,
    nudgeEpochs,
    challengeEpochs,
    effectiveGraceDeadlineEpoch,
    claimOpenEpoch,
    claimFinalizeEpoch,
    nudgeCount,
    lastNudgeEpoch,
    lastNudgeTick,
    activeBeneficiaryCommitHash32,
    activeBeneficiaryCommitHex: bytesToHex(activeBeneficiaryCommitHash32, true),
    pendingBeneficiaryCommitHash32,
    pendingBeneficiaryCommitHex: bytesToHex(pendingBeneficiaryCommitHash32, true),
    hasPendingBeneficiary,
    pendingBeneficiaryActivationEpoch,
    revealedBeneficiary32,
    revealedBeneficiaryIdentity,
  }
}

/**
 * Decodes `QKEEP::getVaultContactBlobs_output` (422 bytes exact).
 */
export function decodeGetVaultContactBlobsOutput(bytes: Uint8Array): DecodedVaultContactBlobs {
  if (bytes.byteLength < SIZEOF_GET_VAULT_CONTACT_BLOBS_OUTPUT) {
    throw new RangeError(
      `getVaultContactBlobs_output too short: expected ${SIZEOF_GET_VAULT_CONTACT_BLOBS_OUTPUT}B, got ${bytes.byteLength}B`,
    )
  }
  return {
    found: bytes[0] === 1,
    notifyFlags: bytes[1] ?? 0,
    primaryCipherLen: bytes[2] ?? 0,
    backupCipherLen: bytes[3] ?? 0,
    relayerKeyEpoch: readU16LE(bytes, 4),
    primaryEncryptedContact: bytes.slice(6, 214),
    backupEncryptedContact: bytes.slice(214, 422),
  }
}

/**
 * Decodes `QKEEP::getProtocolStats_output` (56 bytes exact).
 */
export function decodeGetProtocolStatsOutput(bytes: Uint8Array): DecodedProtocolStats {
  if (bytes.byteLength < SIZEOF_GET_PROTOCOL_STATS_OUTPUT) {
    throw new RangeError(
      `getProtocolStats_output too short: expected ${SIZEOF_GET_PROTOCOL_STATS_OUTPUT}B, got ${bytes.byteLength}B`,
    )
  }
  return {
    launchEpoch: readU16LE(bytes, 0),
    currentEpoch: readU16LE(bytes, 2),
    currentPerVaultCapQu: readI64LE(bytes, 8),
    activeVaultCount: readU64LE(bytes, 16),
    totalLockedQu: readI64LE(bytes, 24),
    totalClaimedQu: readI64LE(bytes, 32),
    totalDividendsDistributedQu: readI64LE(bytes, 40),
    accumulatedFeeRemainderQu: readI64LE(bytes, 48),
  }
}

/**
 * Decodes `QKEEP::getHeirCommitment_output` (184 bytes in v0.2; tolerates 112-byte v0.1 responses
 * by defaulting the appended v0.2 salt/epoch fields to zero when lagging nodes omit them):
 *   0        found (u8)
 *   1        state (u8)
 *   8..39    activeBeneficiaryCommitHash (32B)
 *   40..71   pendingBeneficiaryCommitHash (32B)
 *   72..73   pendingBeneficiaryActivationEpoch (u16 LE)
 *   80..111  revealedBeneficiary (32B)
 *   112..143 salt32 (32B, v0.2)
 *   144..175 pendingSalt32 (32B, v0.2)
 *   176..177 graceEpochs (u16 LE, v0.2)
 *   178..179 nudgeEpochs (u16 LE, v0.2)
 *   180..181 challengeEpochs (u16 LE, v0.2)
 *   182..183 [2B pad]
 */
export function decodeGetHeirCommitmentOutput(bytes: Uint8Array): DecodedHeirCommitment {
  if (bytes.byteLength < SIZEOF_GET_HEIR_COMMITMENT_OUTPUT_V01) {
    throw new RangeError(
      `getHeirCommitment_output too short: expected >=${SIZEOF_GET_HEIR_COMMITMENT_OUTPUT_V01}B (v0.2=${SIZEOF_GET_HEIR_COMMITMENT_OUTPUT}B), got ${bytes.byteLength}B`,
    )
  }
  const activeBeneficiaryCommitHash32 = bytes.slice(8, 40)
  const pendingBeneficiaryCommitHash32 = bytes.slice(40, 72)
  const revealedBeneficiary32 = bytes.slice(80, 112)
  const salt32 = bytes.byteLength >= 144 ? bytes.slice(112, 144) : new Uint8Array(32)
  const pendingSalt32 = bytes.byteLength >= 176 ? bytes.slice(144, 176) : new Uint8Array(32)
  const graceEpochs = bytes.byteLength >= 178 ? readU16LE(bytes, 176) : 0
  const nudgeEpochs = bytes.byteLength >= 180 ? readU16LE(bytes, 178) : 0
  const challengeEpochs = bytes.byteLength >= 182 ? readU16LE(bytes, 180) : 0
  return {
    found: bytes[0] === 1,
    state: (bytes[1] ?? 0) as VaultStateCode,
    activeBeneficiaryCommitHash32,
    activeBeneficiaryCommitHex: bytesToHex(activeBeneficiaryCommitHash32, true),
    pendingBeneficiaryCommitHash32,
    pendingBeneficiaryCommitHex: bytesToHex(pendingBeneficiaryCommitHash32, true),
    pendingBeneficiaryActivationEpoch: readU16LE(bytes, 72),
    revealedBeneficiary32,
    revealedBeneficiaryIdentity: isNullPublicKey32(revealedBeneficiary32)
      ? null
      : publicKey32ToIdentity(revealedBeneficiary32),
    salt32,
    pendingSalt32,
    saltHex: bytesToHex(salt32, true),
    pendingSaltHex: bytesToHex(pendingSalt32, true),
    graceEpochs,
    nudgeEpochs,
    challengeEpochs,
  }
}
