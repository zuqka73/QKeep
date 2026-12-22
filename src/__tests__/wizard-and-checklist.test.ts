import { beforeEach, describe, expect, it } from 'vitest'
import { deriveAccountFromSeedInput, isValidQubicAddress } from '../lib/crypto/qubic-keys'
import { clearMemoryStorageForTests } from '../lib/keystore/storage'
import {
  clearCachedSessionSeed,
  clearEncryptedKeystore,
  hasCachedSessionUnlock,
  saveEncryptedKeystore,
  withUnlockedSeedOrSession,
} from '../lib/keystore/vault-keystore'
import { MIN_VAULT_DEPOSIT_QU } from '../lib/qkeep/constants'
import {
  buildKitForHeirSelection,
  deriveHeirFromPastedSeed,
  generateHeirAccount,
  validatePastedHeirAddress,
} from '../lib/qkeep/heir-wizard'
import { computeSetupChecklistState, formatEpochWithDate } from '../lib/qkeep/setup-checklist'

const TEST_PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const TEST_HEIR_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'

describe('Heir Wizard Helpers, Setup Checklist State Machine & Session Unlock Cache', () => {
  beforeEach(() => {
    clearMemoryStorageForTests()
  })

  it('generates a fresh heir seed and derives a valid checksummed Qubic identity', async () => {
    const generated = await generateHeirAccount()
    expect(generated.heirSeed).toMatch(/^[a-z]{55}$/)
    expect(isValidQubicAddress(generated.beneficiaryIdentity)).toBe(true)

    const reDerived = await deriveAccountFromSeedInput(generated.heirSeed)
    expect(reDerived.identity).toBe(generated.beneficiaryIdentity)
  })

  it('derives heir address from a pasted 55-char seed and rejects invalid seeds', async () => {
    const derived = await deriveHeirFromPastedSeed(`  ${TEST_HEIR_SEED}  `)
    expect(derived.heirSeed).toBe(TEST_HEIR_SEED)
    expect(isValidQubicAddress(derived.beneficiaryIdentity)).toBe(true)

    await expect(deriveHeirFromPastedSeed('too-short')).rejects.toThrow(/55 lowercase/)
    await expect(deriveHeirFromPastedSeed(TEST_HEIR_SEED.toUpperCase())).rejects.toThrow(
      /55 lowercase/,
    )
  })

  it('validates pasted heir addresses, checksums, and rejects self-inheritance', async () => {
    const principal = await deriveAccountFromSeedInput(TEST_PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(TEST_HEIR_SEED)

    const valid = validatePastedHeirAddress(heir.identity, principal.identity)
    expect(valid.valid).toBe(true)
    expect(valid.normalized).toBe(heir.identity)
    expect(valid.error).toBeNull()

    // Corrupt last checksum char
    const badChar = heir.identity.endsWith('A') ? 'B' : 'A'
    const corrupted = heir.identity.slice(0, -1) + badChar
    const badCheck = validatePastedHeirAddress(corrupted, principal.identity)
    expect(badCheck.valid).toBe(false)
    expect(badCheck.error).toMatch(/valid 60-character/i)

    // Self-address rejected
    const selfCheck = validatePastedHeirAddress(principal.identity, principal.identity)
    expect(selfCheck.valid).toBe(false)
    expect(selfCheck.error).toMatch(/differ/i)
  })

  it('builds recovery kits with heirSeed for seed paths and without heirSeed for address-only path', async () => {
    const principal = await deriveAccountFromSeedInput(TEST_PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(TEST_HEIR_SEED)
    const fixedSalt = new Uint8Array(32).fill(0x55)

    const generatedKit = buildKitForHeirSelection({
      mode: 'generate',
      contractIndex: 30,
      networkLabel: 'Local Testnet',
      principalIdentity: principal.identity,
      beneficiaryIdentity: heir.identity,
      heirSeed: TEST_HEIR_SEED,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      salt32: fixedSalt,
    })
    expect(generatedKit.kit.heirSeed).toBe(TEST_HEIR_SEED)
    expect(generatedKit.salt32).toEqual(fixedSalt)

    const addressOnlyKit = buildKitForHeirSelection({
      mode: 'paste-address',
      contractIndex: 30,
      networkLabel: 'Local Testnet',
      principalIdentity: principal.identity,
      beneficiaryIdentity: heir.identity,
      heirSeed: TEST_HEIR_SEED, // must NOT be embedded in paste-address mode
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      salt32: fixedSalt,
    })
    expect(addressOnlyKit.kit.heirSeed).toBeUndefined()
    expect(addressOnlyKit.kit.commitHashHex).toBe(generatedKit.kit.commitHashHex)
  })

  it('transitions the 5-step setup checklist from unfunded -> funded -> kit confirmed -> active vault', () => {
    const step1 = computeSetupChecklistState({
      hasKeystore: true,
      walletBalanceQu: 0n,
      hasActiveVault: false,
      kitDownloadedAndConfirmed: false,
    })
    expect(step1.isComplete).toBe(false)
    expect(step1.currentStepId).toBe('fund')
    expect(step1.completedCount).toBe(1)
    expect(step1.steps[0]?.status).toBe('done')
    expect(step1.steps[1]?.status).toBe('current')

    const step2 = computeSetupChecklistState({
      hasKeystore: true,
      walletBalanceQu: MIN_VAULT_DEPOSIT_QU,
      hasActiveVault: false,
      kitDownloadedAndConfirmed: false,
    })
    expect(step2.isComplete).toBe(false)
    expect(step2.currentStepId).toBe('lock')
    expect(step2.completedCount).toBe(2)

    const step3 = computeSetupChecklistState({
      hasKeystore: true,
      walletBalanceQu: MIN_VAULT_DEPOSIT_QU,
      hasActiveVault: false,
      kitDownloadedAndConfirmed: true,
    })
    expect(step3.isComplete).toBe(false)
    expect(step3.currentStepId).toBe('lock')
    expect(step3.completedCount).toBe(3)
    expect(step3.steps[3]?.status).toBe('done')

    const complete = computeSetupChecklistState({
      hasKeystore: true,
      walletBalanceQu: 0n,
      hasActiveVault: true,
      kitDownloadedAndConfirmed: false,
    })
    expect(complete.isComplete).toBe(true)
    expect(complete.completedCount).toBe(5)
    expect(complete.steps.every((s) => s.status === 'done')).toBe(true)
  })

  it('formats epoch numbers with estimated human dates', () => {
    const fixedNow = new Date('2026-01-01T00:00:00Z')
    expect(formatEpochWithDate(242, 240, fixedNow)).toBe('Ep 242 (~Jan 15)')
    expect(formatEpochWithDate(242, 0, fixedNow)).toBe('Ep 242')
    expect(formatEpochWithDate(0, 240, fixedNow)).toBe('—')
  })

  it('caches decrypted seed in session storage after unlock and clears on lock/logout', async () => {
    const meta = await saveEncryptedKeystore({
      seedInput: TEST_PRINCIPAL_SEED,
      passphrase: 'correct-horse-battery',
      kdf: 'pbkdf2-sha256',
      pbkdf2Params: { iterations: 5000 },
    })

    expect(await hasCachedSessionUnlock(meta.identity)).toBe(false)
    await expect(withUnlockedSeedOrSession(undefined, (seed) => seed)).rejects.toThrow(
      /Passphrase is required/,
    )

    // First unlock with passphrase caches seed in session storage
    const firstSeed = await withUnlockedSeedOrSession('correct-horse-battery', (seed) => seed)
    expect(firstSeed).toBe(TEST_PRINCIPAL_SEED)
    expect(await hasCachedSessionUnlock(meta.identity)).toBe(true)

    // Subsequent call works with no passphrase (served from session cache)
    const cachedSeed = await withUnlockedSeedOrSession(undefined, (seed) => seed)
    expect(cachedSeed).toBe(TEST_PRINCIPAL_SEED)

    // Explicit lock wipes session cache
    await clearCachedSessionSeed()
    expect(await hasCachedSessionUnlock(meta.identity)).toBe(false)
    await expect(withUnlockedSeedOrSession(undefined, (seed) => seed)).rejects.toThrow(
      /Passphrase is required/,
    )

    // Re-unlock then clearEncryptedKeystore (logout) also clears session cache
    await withUnlockedSeedOrSession('correct-horse-battery', (seed) => seed)
    expect(await hasCachedSessionUnlock(meta.identity)).toBe(true)
    await clearEncryptedKeystore()
    expect(await hasCachedSessionUnlock(meta.identity)).toBe(false)
  })
})
