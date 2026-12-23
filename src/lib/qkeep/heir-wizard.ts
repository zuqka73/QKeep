import { generateRandomSalt32 } from '../crypto/k12'
import {
  deriveAccountFromSeedInput,
  generateRandomQubicSeed55,
  isValidQubicAddress,
} from '../crypto/qubic-keys'
import { extensionStorage, type KeyValueStorage } from '../keystore/storage'
import {
  buildHeirRecoveryKit,
  type HeirRecoveryKitV1,
  type OffchainKitClaimMaterialV1,
} from './recovery-kit'

export type HeirWizardMode = 'generate' | 'paste-seed' | 'paste-address'

export interface HeirAccountDraft {
  heirSeed: string
  beneficiaryIdentity: string
}

export interface HeirAddressValidation {
  valid: boolean
  normalized: string
  error: string | null
}

export interface BuiltHeirWizardKit {
  kit: HeirRecoveryKitV1
  commitHash32: Uint8Array
  salt32: Uint8Array
  kitCheckTag4?: Uint8Array
  confirmationCode: string
  beneficiaryIdentity: string
  mode: HeirWizardMode
}

/**
 * Non-secret UX metadata cached locally per principal identity so the setup checklist
 * and "Re-download heir kit" button know the last confirmed heir address without ever
 * persisting any heir seed to disk.
 */
export interface LocalVaultUxMeta {
  lastHeirAddress?: string
  heirKitConfirmedAt?: string
  lastKitConfirmationCode?: string
  lastKitCheckTagHex?: string
  hasKitPassphrase?: boolean
}

const HEIR_SEED_55_REGEX = /^[a-z]{55}$/
const LOCAL_VAULT_UX_META_PREFIX = 'qkeep.vault.uxmeta.v1.'

/**
 * Path 1 ("Create one for me"): generates a fresh unbiased 55-char Qubic seed
 * and derives its 60-char uppercase checksummed identity.
 */
export async function generateHeirAccount(): Promise<HeirAccountDraft> {
  const heirSeed = generateRandomQubicSeed55()
  const derived = await deriveAccountFromSeedInput(heirSeed)
  return {
    heirSeed,
    beneficiaryIdentity: derived.identity,
  }
}

/**
 * Path 2 ("Paste heir's seed"): validates a 55-char lowercase Qubic seed and
 * derives its 60-char Qubic identity for user confirmation.
 */
export async function deriveHeirFromPastedSeed(rawSeed: string): Promise<HeirAccountDraft> {
  const trimmed = rawSeed.trim()
  if (!HEIR_SEED_55_REGEX.test(trimmed)) {
    throw new Error('Heir seed must be exactly 55 lowercase letters (a-z).')
  }
  const derived = await deriveAccountFromSeedInput(trimmed)
  return {
    heirSeed: trimmed,
    beneficiaryIdentity: derived.identity,
  }
}

/**
 * Path 3 ("Paste heir's address"): validates a 60-char checksummed Qubic identity
 * and rejects self-inheritance (principal === beneficiary).
 */
export function validatePastedHeirAddress(
  rawAddress: string,
  principalIdentity?: string,
): HeirAddressValidation {
  const normalized = rawAddress.trim().toUpperCase()
  if (!normalized) {
    return { valid: false, normalized: '', error: null }
  }
  if (!isValidQubicAddress(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid 60-character uppercase Qubic address (checksum verified).',
    }
  }
  if (principalIdentity && normalized === principalIdentity.trim().toUpperCase()) {
    return {
      valid: false,
      normalized,
      error: 'Heir address should differ from your own vault address.',
    }
  }
  return { valid: true, normalized, error: null }
}

/**
 * Builds the `HeirRecoveryKitV1` + 32-byte salt + K12 commitment for any of the 3 wizard paths.
 * Embeds `heirSeed` for `'generate'` and `'paste-seed'`; omits it for `'paste-address'`.
 */
export function buildKitForHeirSelection(params: {
  mode: HeirWizardMode
  vaultMode?: 'contract' | 'offchain'
  contractIndex: number
  networkLabel: string
  principalIdentity: string
  beneficiaryIdentity: string
  heirSeed?: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  salt32?: Uint8Array
  offchainClaim?: OffchainKitClaimMaterialV1
}): BuiltHeirWizardKit {
  const addrCheck = validatePastedHeirAddress(params.beneficiaryIdentity, params.principalIdentity)
  if (!addrCheck.valid) {
    throw new Error(addrCheck.error || 'Invalid heir Qubic address.')
  }

  const salt32 = params.salt32 ? new Uint8Array(params.salt32) : generateRandomSalt32()
  const includeSeed = params.mode !== 'paste-address' ? params.heirSeed?.trim() : undefined

  const built = buildHeirRecoveryKit({
    ...(params.vaultMode ? { vaultMode: params.vaultMode } : {}),
    contractIndex: params.contractIndex,
    networkLabel: params.networkLabel,
    principalIdentity: params.principalIdentity,
    beneficiaryIdentity: addrCheck.normalized,
    salt32,
    graceEpochs: params.graceEpochs,
    nudgeEpochs: params.nudgeEpochs,
    challengeEpochs: params.challengeEpochs,
    ...(includeSeed ? { heirSeed: includeSeed } : {}),
    ...(params.offchainClaim ? { offchainClaim: params.offchainClaim } : {}),
  })

  return {
    ...built,
    beneficiaryIdentity: addrCheck.normalized,
    mode: params.mode,
  }
}

export async function loadLocalVaultUxMeta(
  principalIdentity: string,
  storage: KeyValueStorage = extensionStorage,
): Promise<LocalVaultUxMeta> {
  const key = `${LOCAL_VAULT_UX_META_PREFIX}${principalIdentity.trim()}`
  const saved = await storage.get<LocalVaultUxMeta>(key)
  return saved ?? {}
}

export async function saveLocalVaultUxMeta(
  principalIdentity: string,
  patch: Partial<LocalVaultUxMeta>,
  storage: KeyValueStorage = extensionStorage,
): Promise<LocalVaultUxMeta> {
  const key = `${LOCAL_VAULT_UX_META_PREFIX}${principalIdentity.trim()}`
  const existing = await loadLocalVaultUxMeta(principalIdentity, storage)
  const merged: LocalVaultUxMeta = { ...existing, ...patch }
  await storage.set(key, merged)
  return merged
}
