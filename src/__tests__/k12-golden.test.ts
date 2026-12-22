import { describe, expect, it } from 'vitest'
import {
  buildHeirCommitPreimage,
  computeHeirCommitHash,
  k12Hash,
  QKEEP_HEIR_DOMAIN_TAG,
  QKEEP_HEIR_PREIMAGE_SIZE,
} from '../lib/crypto/k12'
import { publicKey32ToIdentity } from '../lib/crypto/qubic-keys'
import { bytesToHex, bytesToUtf8, writeU64LE } from '../lib/encoding'
import { buildHeirRecoveryKit, parseAndVerifyHeirRecoveryKit } from '../lib/qkeep/recovery-kit'

describe('QKeep Golden K12 Commit-Reveal Acceptance Gate (TESTING.md §2)', () => {
  const EXPECTED_GOLDEN_HEX =
    '2E5BC343513F85702E67238B66609491CA118852807A8836FAD18180D4C26D7E'

  function makeCanonicalInputs() {
    const principal32 = new Uint8Array(32)
    writeU64LE(principal32, 0, 1n)
    writeU64LE(principal32, 8, 2n)
    writeU64LE(principal32, 16, 3n)
    writeU64LE(principal32, 24, 4n)

    const beneficiary32 = new Uint8Array(32)
    writeU64LE(beneficiary32, 0, 5n)
    writeU64LE(beneficiary32, 8, 6n)
    writeU64LE(beneficiary32, 16, 7n)
    writeU64LE(beneficiary32, 24, 8n)

    const salt32 = new Uint8Array(32)
    for (let i = 0; i < 32; i++) {
      salt32[i] = 0x10 + i
    }
    return { principal32, beneficiary32, salt32 }
  }

  it('produces the exact 32-byte K12 golden digest 2E5BC343...D4C26D7E matching qubic/core KangarooTwelve', () => {
    const { principal32, beneficiary32, salt32 } = makeCanonicalInputs()
    const preimage = buildHeirCommitPreimage(principal32, beneficiary32, salt32)

    expect(preimage.byteLength).toBe(QKEEP_HEIR_PREIMAGE_SIZE)
    expect(preimage.byteLength).toBe(112)
    expect(bytesToUtf8(preimage.subarray(0, 16))).toBe('QKEEP-HEIR-V1-01')
    expect(QKEEP_HEIR_DOMAIN_TAG).toBe('QKEEP-HEIR-V1-01')

    const commit32 = computeHeirCommitHash(principal32, beneficiary32, salt32)
    expect(commit32.byteLength).toBe(32)
    expect(bytesToHex(commit32, true)).toBe(EXPECTED_GOLDEN_HEX)
  })

  it('round-trips canonical inputs through Heir_Recovery_Kit.json with exact golden commitment', () => {
    const { principal32, beneficiary32, salt32 } = makeCanonicalInputs()
    const principalIdentity = publicKey32ToIdentity(principal32)
    const beneficiaryIdentity = publicKey32ToIdentity(beneficiary32)

    const { kit, commitHash32, confirmationCode } = buildHeirRecoveryKit({
      contractIndex: 30,
      networkLabel: 'Local Testnet',
      principalIdentity,
      beneficiaryIdentity,
      salt32,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
    })

    expect(bytesToHex(commitHash32, true)).toBe(EXPECTED_GOLDEN_HEX)
    expect(kit.commitHashHex).toBe(EXPECTED_GOLDEN_HEX)
    expect(confirmationCode).toBe('C26D7E')

    const parsed = parseAndVerifyHeirRecoveryKit(JSON.stringify(kit))
    expect(parsed.computedCommitHashHex).toBe(EXPECTED_GOLDEN_HEX)
  })

  it('matches Qubic.Net QubicCryptTests KangarooTwelve vector (00..09)', () => {
    const input = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09])
    const digest = k12Hash(input, 32)
    expect(bytesToHex(digest, false)).toBe(
      'e5ef1dd415a069d5c1ee20a731c271d751ec9f301bfb8a51acf27828d231e305',
    )
  })

  it('changes commitment hash on any single-bit mutation in principal, heir, or salt', () => {
    const { principal32, beneficiary32, salt32 } = makeCanonicalInputs()
    const baseHex = bytesToHex(computeHeirCommitHash(principal32, beneficiary32, salt32), true)

    const pMut = new Uint8Array(principal32)
    pMut[0]! ^= 0x01
    expect(bytesToHex(computeHeirCommitHash(pMut, beneficiary32, salt32), true)).not.toBe(baseHex)

    const hMut = new Uint8Array(beneficiary32)
    hMut[31]! ^= 0x80
    expect(bytesToHex(computeHeirCommitHash(principal32, hMut, salt32), true)).not.toBe(baseHex)

    const sMut = new Uint8Array(salt32)
    sMut[15]! ^= 0x40
    expect(bytesToHex(computeHeirCommitHash(principal32, beneficiary32, sMut), true)).not.toBe(
      baseHex,
    )
  })
})
