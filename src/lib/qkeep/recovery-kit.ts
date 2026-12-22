import { computeHeirCommitHash, QKEEP_HEIR_DOMAIN_TAG } from '../crypto/k12'
import { addressToPublicKey32 } from '../crypto/qubic-keys'
import { bytesToHex, hexToBytes } from '../encoding'

/**
 * Offline Heir Recovery Kit JSON artifact (QKEEP_SPEC.md §12.3).
 * Generated client-side before `createVault` / `updateBeneficiary` and handed to the heir
 * so they can execute commit-reveal `initiateClaim` without exposing their identity on-chain
 * while the principal is alive.
 */
export interface HeirRecoveryKitV1 {
  schema: 'qkeep-heir-recovery-kit-v1'
  domainTag: typeof QKEEP_HEIR_DOMAIN_TAG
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
}

export interface BuildRecoveryKitParams {
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity: string
  salt32: Uint8Array
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
}

export function buildHeirRecoveryKit(params: BuildRecoveryKitParams): {
  kit: HeirRecoveryKitV1
  commitHash32: Uint8Array
  confirmationCode: string
} {
  const principalPk = addressToPublicKey32(params.principalIdentity)
  const beneficiaryPk = addressToPublicKey32(params.beneficiaryIdentity)
  const commitHash32 = computeHeirCommitHash(principalPk, beneficiaryPk, params.salt32)
  const commitHashHex = bytesToHex(commitHash32, true)
  const saltHex = bytesToHex(params.salt32, true)

  const kit: HeirRecoveryKitV1 = {
    schema: 'qkeep-heir-recovery-kit-v1',
    domainTag: QKEEP_HEIR_DOMAIN_TAG,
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
  }

  // Last 6 hex chars of commitment hash serve as the human-verifiable download confirmation code
  const confirmationCode = commitHashHex.slice(-6)
  return { kit, commitHash32, confirmationCode }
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

  return {
    kit: {
      schema: 'qkeep-heir-recovery-kit-v1',
      domainTag: QKEEP_HEIR_DOMAIN_TAG,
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
    },
    principalPublicKey32,
    beneficiaryPublicKey32,
    salt32,
    computedCommitHash32,
    computedCommitHashHex,
  }
}
