import { computeHeirCommitHash, QKEEP_HEIR_DOMAIN_TAG } from '../crypto/k12'
import { addressToPublicKey32, isValidQubicAddress } from '../crypto/qubic-keys'
import { bytesToHex, hexToBytes } from '../encoding'
import { type DecodedHeirCommitment } from './codec'

const HEIR_SEED_55_REGEX = /^[a-z]{55}$/

/**
 * Offline Heir Recovery Kit JSON artifact (QKEEP_SPEC.md §12.3).
 * Generated client-side before `createVault` / `updateBeneficiary` and handed to the heir
 * so they can execute commit-reveal `initiateClaim` without exposing their identity on-chain
 * while the principal is alive.
 *
 * v0.2 additive fields:
 *  - `heirSeed`: optional 55-char lowercase Qubic seed (PLAINTEXT v1 — the kit file IS the heir account).
 *  - `source`: optional provenance marker (e.g. `'chain-redownload'` when rebuilt from chain salt).
 */
export type OffchainKitWrapMode = 'kit-aes-gcm' | 'passphrase-argon2id'

export interface OffchainKitClaimMaterialV1 {
  version: 1
  wrapMode: OffchainKitWrapMode
  /** Present when `wrapMode === 'kit-aes-gcm'`: 64-hex random 256-bit AES key (kept strictly off-chain). */
  wrapKeyHex?: string
  /** Present when `wrapMode === 'passphrase-argon2id'`: Argon2id KDF parameters + 32B salt. */
  argon2Params?: {
    memoryKiB: number
    timeCost: number
    parallelism: number
  }
  kdfSaltB64?: string
  /** 12-byte AES-256-GCM IV (Base64). */
  ivB64: string
  /** AES-256-GCM ciphertext + 16B tag over UTF-8 JSON `{ seed, seedKind }`, with `AAD = commitHash32`. */
  cipherB64: string
  /** 8-hex-char (`4B`) `computeKitCheckTag4(commitHash32, salt32)` for fast chain-match display. */
  kitCheckTagHex: string
}

export interface HeirRecoveryKitV1 {
  schema: 'qkeep-heir-recovery-kit-v1'
  domainTag: typeof QKEEP_HEIR_DOMAIN_TAG
  vaultMode?: 'contract' | 'offchain'
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity: string
  saltHex: string
  commitHashHex: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  createdAt: string
  heirSeed?: string
  source?: 'chain-redownload' | 'local-regenerate'
  offchainClaim?: OffchainKitClaimMaterialV1
}

export interface BuildRecoveryKitParams {
  vaultMode?: 'contract' | 'offchain'
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity: string
  salt32: Uint8Array
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  heirSeed?: string
  source?: 'chain-redownload' | 'local-regenerate'
  offchainClaim?: OffchainKitClaimMaterialV1
}

export interface RebuildKitFromChainParams {
  commitment: DecodedHeirCommitment
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity?: string
  heirSeed?: string
}

function normalizeOptionalHeirSeed(heirSeed?: string): string | undefined {
  if (heirSeed === undefined) return undefined
  const trimmed = heirSeed.trim()
  if (!trimmed) return undefined
  if (!HEIR_SEED_55_REGEX.test(trimmed)) {
    throw new Error('heirSeed must be a 55-character lowercase a-z Qubic seed')
  }
  return trimmed
}

export function buildHeirRecoveryKit(params: BuildRecoveryKitParams): {
  kit: HeirRecoveryKitV1
  commitHash32: Uint8Array
  salt32: Uint8Array
  confirmationCode: string
} {
  const principalPk = addressToPublicKey32(params.principalIdentity)
  const beneficiaryPk = addressToPublicKey32(params.beneficiaryIdentity)
  const commitHash32 = computeHeirCommitHash(principalPk, beneficiaryPk, params.salt32)
  const commitHashHex = bytesToHex(commitHash32, true)
  const saltHex = bytesToHex(params.salt32, true)
  const normalizedHeirSeed = normalizeOptionalHeirSeed(params.heirSeed)

  const kit: HeirRecoveryKitV1 = {
    schema: 'qkeep-heir-recovery-kit-v1',
    domainTag: QKEEP_HEIR_DOMAIN_TAG,
    ...(params.vaultMode ? { vaultMode: params.vaultMode } : {}),
    contractIndex: params.contractIndex,
    networkLabel: params.networkLabel,
    principalIdentity: params.principalIdentity.trim(),
    beneficiaryIdentity: params.beneficiaryIdentity.trim(),
    saltHex,
    commitHashHex,
    graceEpochs: params.graceEpochs,
    nudgeEpochs: params.nudgeEpochs,
    challengeEpochs: params.challengeEpochs,
    createdAt: new Date().toISOString(),
    ...(normalizedHeirSeed ? { heirSeed: normalizedHeirSeed } : {}),
    ...(params.source ? { source: params.source } : {}),
    ...(params.offchainClaim ? { offchainClaim: params.offchainClaim } : {}),
  }

  // Last 6 hex chars of commitment hash serve as the human-verifiable download confirmation code
  const confirmationCode = commitHashHex.slice(-6)
  return { kit, commitHash32, salt32: new Uint8Array(params.salt32), confirmationCode }
}

/**
 * Reconstructs a `HeirRecoveryKitV1` JSON object from on-chain `getHeirCommitment` state (v0.2),
 * using the chain-stored `salt32`, timer epochs, and active commitment hash.
 */
export function rebuildKitFromChainCommitment(params: RebuildKitFromChainParams): {
  kit: HeirRecoveryKitV1
  confirmationCode: string
  commitMatches: boolean | null
} {
  const { commitment } = params
  if (!commitment.found) {
    throw new Error('No on-chain vault commitment found for this principal')
  }

  const principalIdentity = params.principalIdentity.trim()
  const principalPk = addressToPublicKey32(principalIdentity)
  const beneficiaryIdentity =
    params.beneficiaryIdentity?.trim() || commitment.revealedBeneficiaryIdentity || ''
  const normalizedHeirSeed = normalizeOptionalHeirSeed(params.heirSeed)

  const commitHashHex = commitment.activeBeneficiaryCommitHex.toUpperCase()
  const saltHex = commitment.saltHex.toUpperCase()

  let commitMatches: boolean | null = null
  if (beneficiaryIdentity && isValidQubicAddress(beneficiaryIdentity)) {
    const beneficiaryPk = addressToPublicKey32(beneficiaryIdentity)
    const computedHex = bytesToHex(
      computeHeirCommitHash(principalPk, beneficiaryPk, commitment.salt32),
      true,
    )
    commitMatches = computedHex === commitHashHex
  }

  const kit: HeirRecoveryKitV1 = {
    schema: 'qkeep-heir-recovery-kit-v1',
    domainTag: QKEEP_HEIR_DOMAIN_TAG,
    contractIndex: params.contractIndex,
    networkLabel: params.networkLabel,
    principalIdentity,
    beneficiaryIdentity,
    saltHex,
    commitHashHex,
    graceEpochs: commitment.graceEpochs,
    nudgeEpochs: commitment.nudgeEpochs,
    challengeEpochs: commitment.challengeEpochs,
    createdAt: new Date().toISOString(),
    source: 'chain-redownload',
    ...(normalizedHeirSeed ? { heirSeed: normalizedHeirSeed } : {}),
  }

  return {
    kit,
    confirmationCode: commitHashHex.slice(-6),
    commitMatches,
  }
}

function parseOptionalOffchainClaim(raw: unknown): OffchainKitClaimMaterialV1 | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object') {
    throw new Error('Malformed offchainClaim object in Heir Recovery Kit')
  }
  const c = raw as Partial<OffchainKitClaimMaterialV1>
  if (c.version !== 1) {
    throw new Error(`Unsupported offchainClaim version: ${String(c.version)}`)
  }
  if (c.wrapMode !== 'kit-aes-gcm' && c.wrapMode !== 'passphrase-argon2id') {
    throw new Error(`Invalid offchainClaim wrapMode: ${String(c.wrapMode)}`)
  }
  if (
    typeof c.ivB64 !== 'string' ||
    !c.ivB64.trim() ||
    typeof c.cipherB64 !== 'string' ||
    !c.cipherB64.trim() ||
    typeof c.kitCheckTagHex !== 'string' ||
    !/^[0-9a-fA-F]{8}$/.test(c.kitCheckTagHex.trim())
  ) {
    throw new Error('offchainClaim is missing valid ivB64, cipherB64, or 8-hex kitCheckTagHex')
  }

  if (c.wrapMode === 'kit-aes-gcm') {
    const cleanKey = (c.wrapKeyHex ?? '').trim().replace(/^0x/i, '')
    if (!/^[0-9a-fA-F]{64}$/.test(cleanKey)) {
      throw new Error('offchainClaim (kit-aes-gcm) requires a 64-hex-char wrapKeyHex')
    }
    return {
      version: 1,
      wrapMode: 'kit-aes-gcm',
      wrapKeyHex: cleanKey.toLowerCase(),
      ivB64: c.ivB64.trim(),
      cipherB64: c.cipherB64.trim(),
      kitCheckTagHex: c.kitCheckTagHex.trim().toUpperCase(),
    }
  }

  if (
    typeof c.kdfSaltB64 !== 'string' ||
    !c.kdfSaltB64.trim() ||
    !c.argon2Params ||
    typeof c.argon2Params.memoryKiB !== 'number' ||
    typeof c.argon2Params.timeCost !== 'number' ||
    typeof c.argon2Params.parallelism !== 'number'
  ) {
    throw new Error('offchainClaim (passphrase-argon2id) is missing kdfSaltB64 or argon2Params')
  }

  return {
    version: 1,
    wrapMode: 'passphrase-argon2id',
    kdfSaltB64: c.kdfSaltB64.trim(),
    argon2Params: {
      memoryKiB: c.argon2Params.memoryKiB,
      timeCost: c.argon2Params.timeCost,
      parallelism: c.argon2Params.parallelism,
    },
    ivB64: c.ivB64.trim(),
    cipherB64: c.cipherB64.trim(),
    kitCheckTagHex: c.kitCheckTagHex.trim().toUpperCase(),
  }
}

export function parseAndVerifyHeirRecoveryKit(jsonText: string): {
  kit: HeirRecoveryKitV1
  principalPublicKey32: Uint8Array
  beneficiaryPublicKey32: Uint8Array
  salt32: Uint8Array
  computedCommitHash32: Uint8Array
  computedCommitHashHex: string
} {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch {
    throw new Error('Heir Recovery Kit is not valid JSON')
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('Malformed Heir Recovery Kit object')
  }

  const candidate = raw as Partial<HeirRecoveryKitV1>
  if (candidate.schema !== 'qkeep-heir-recovery-kit-v1') {
    throw new Error('Unsupported Heir Recovery Kit schema version')
  }
  if (candidate.domainTag !== QKEEP_HEIR_DOMAIN_TAG) {
    throw new Error(`Invalid domainTag: expected ${QKEEP_HEIR_DOMAIN_TAG}`)
  }
  if (!candidate.principalIdentity || !candidate.beneficiaryIdentity || !candidate.saltHex) {
    throw new Error('Recovery Kit is missing principalIdentity, beneficiaryIdentity, or saltHex')
  }

  const principalPublicKey32 = addressToPublicKey32(candidate.principalIdentity)
  const beneficiaryPublicKey32 = addressToPublicKey32(candidate.beneficiaryIdentity)
  const salt32 = hexToBytes(candidate.saltHex)
  if (salt32.byteLength !== 32) {
    throw new Error('Recovery Kit saltHex must decode to 32 bytes')
  }

  const computedCommitHash32 = computeHeirCommitHash(
    principalPublicKey32,
    beneficiaryPublicKey32,
    salt32,
  )
  const computedCommitHashHex = bytesToHex(computedCommitHash32, true)

  if (
    candidate.commitHashHex &&
    candidate.commitHashHex.trim().toUpperCase() !== computedCommitHashHex
  ) {
    throw new Error(
      `Recovery Kit commitHashHex (${candidate.commitHashHex}) does not match K12 preimage (${computedCommitHashHex})`,
    )
  }

  const normalizedHeirSeed =
    typeof candidate.heirSeed === 'string' && candidate.heirSeed.trim().length > 0
      ? normalizeOptionalHeirSeed(candidate.heirSeed)
      : undefined
  const source =
    candidate.source === 'chain-redownload' || candidate.source === 'local-regenerate'
      ? candidate.source
      : undefined
  const vaultMode =
    candidate.vaultMode === 'contract' || candidate.vaultMode === 'offchain'
      ? candidate.vaultMode
      : undefined
  const offchainClaim = parseOptionalOffchainClaim(candidate.offchainClaim)

  return {
    kit: {
      schema: 'qkeep-heir-recovery-kit-v1',
      domainTag: QKEEP_HEIR_DOMAIN_TAG,
      ...(vaultMode ? { vaultMode } : {}),
      contractIndex: Number(candidate.contractIndex ?? 30),
      networkLabel: String(candidate.networkLabel ?? 'Unknown'),
      principalIdentity: candidate.principalIdentity.trim(),
      beneficiaryIdentity: candidate.beneficiaryIdentity.trim(),
      saltHex: bytesToHex(salt32, true),
      commitHashHex: computedCommitHashHex,
      graceEpochs: Number(candidate.graceEpochs ?? 4),
      nudgeEpochs: Number(candidate.nudgeEpochs ?? 2),
      challengeEpochs: Number(candidate.challengeEpochs ?? 2),
      createdAt: String(candidate.createdAt ?? ''),
      ...(normalizedHeirSeed ? { heirSeed: normalizedHeirSeed } : {}),
      ...(source ? { source } : {}),
      ...(offchainClaim ? { offchainClaim } : {}),
    },
    principalPublicKey32,
    beneficiaryPublicKey32,
    salt32,
    computedCommitHash32,
    computedCommitHashHex,
  }
}
