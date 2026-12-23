import { describe, expect, it } from 'vitest'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import {
  buildAndSignQubicTransaction,
  deriveAccountFromSeedInput,
  publicKey32ToIdentity,
} from '../lib/crypto/qubic-keys'
import { bytesToBase64, bytesToHex, bytesToUtf8 } from '../lib/encoding'
import {
  computeKitCheckTag4,
  decodeRpcInputData,
  decodeRpcSignature64,
  encodeOffchainCancelWithdrawAnchor,
  encodeOffchainClaimFinalizeAnchor,
  encodeOffchainClaimInitiateAnchor,
  encodeOffchainExtendGraceAnchor,
  encodeOffchainHeartbeatAnchor,
  encodeOffchainUpdateBeneficiaryAnchor,
  SIZEOF_OFFCHAIN_CANCEL_WITHDRAW,
  SIZEOF_OFFCHAIN_CLAIM_FINALIZE,
  SIZEOF_OFFCHAIN_CLAIM_INITIATE,
  SIZEOF_OFFCHAIN_EXTEND_GRACE,
  SIZEOF_OFFCHAIN_HEARTBEAT,
  SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY,
  tryDecodeOffchainAnchor,
  txIdToDigest32,
  verifyArchivedTxSignature,
} from '../lib/qkeep/offchain-anchor'
import {
  OffchainAnchorFlags,
  OffchainAnchorOpcode,
  QKEEP_OFFCHAIN_INPUT_TYPE,
  QKEEP_OFFCHAIN_MAGIC,
} from '../lib/qkeep/offchain-types'

const PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const HEIR_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'

function makeBytes(len: number, start: number): Uint8Array {
  const b = new Uint8Array(len)
  for (let i = 0; i < len; i++) b[i] = (start + i) & 0xff
  return b
}

describe('Off-Chain Anchor Binary Codec, QKP1 Wire Header & SchnorrQ Tx Verification', () => {
  it('encodes and decodes all 6 QKP1 opcodes at exact spec byte lengths (20B..84B)', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_SEED)
    const salt32 = makeBytes(32, 0x10)
    const commit32 = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt32)
    const tag4 = computeKitCheckTag4(commit32, salt32)
    expect(tag4.byteLength).toBe(4)

    // 1. OP_HEARTBEAT = 64B
    const hbBytes = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: commit32,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      flags: OffchainAnchorFlags.HAS_KIT_PASSPHRASE,
      anchorEpochHint: 235,
    })
    expect(hbBytes.byteLength).toBe(SIZEOF_OFFCHAIN_HEARTBEAT)
    expect(hbBytes.byteLength).toBe(64)
    expect(bytesToUtf8(hbBytes.subarray(0, 4))).toBe('QKP1')

    const hbDecoded = tryDecodeOffchainAnchor(hbBytes)
    expect(hbDecoded).not.toBeNull()
    expect(hbDecoded?.magic).toBe(QKEEP_OFFCHAIN_MAGIC)
    expect(hbDecoded?.opcode).toBe(OffchainAnchorOpcode.HEARTBEAT)
    if (hbDecoded?.opcode === OffchainAnchorOpcode.HEARTBEAT) {
      expect(hbDecoded.beneficiaryCommitHex).toBe(bytesToHex(commit32, true))
      expect(hbDecoded.kitCheckTagHex).toBe(bytesToHex(tag4, true))
      expect(hbDecoded.vaultNonce).toBe(1n)
      expect(hbDecoded.graceEpochs).toBe(4)
      expect(hbDecoded.nudgeEpochs).toBe(2)
      expect(hbDecoded.challengeEpochs).toBe(2)
      expect(hbDecoded.extraGraceEpochs).toBe(0)
      expect(hbDecoded.flags).toBe(OffchainAnchorFlags.HAS_KIT_PASSPHRASE)
      expect(hbDecoded.anchorEpochHint).toBe(235)
    }

    // 2. OP_EXTEND_GRACE = 64B
    const egBytes = encodeOffchainExtendGraceAnchor({
      beneficiaryCommitHash32: commit32,
      kitCheckTag4: tag4,
      vaultNonce: 1n,
      graceEpochs: 6,
      nudgeEpochs: 2,
      challengeEpochs: 3,
      extraGraceEpochs: 12,
      anchorEpochHint: 236,
    })
    expect(egBytes.byteLength).toBe(SIZEOF_OFFCHAIN_EXTEND_GRACE)
    const egDecoded = tryDecodeOffchainAnchor(egBytes)
    expect(egDecoded?.opcode).toBe(OffchainAnchorOpcode.EXTEND_GRACE)
    if (egDecoded?.opcode === OffchainAnchorOpcode.EXTEND_GRACE) {
      expect(egDecoded.extraGraceEpochs).toBe(12)
      expect(egDecoded.graceEpochs).toBe(6)
    }

    // 3. OP_UPDATE_BENEFICIARY = 56B
    const newCommit32 = makeBytes(32, 0x77)
    const newTag4 = makeBytes(4, 0xab)
    const ubBytes = encodeOffchainUpdateBeneficiaryAnchor({
      newBeneficiaryCommitHash32: newCommit32,
      newKitCheckTag4: newTag4,
      vaultNonce: 1n,
      anchorEpochHint: 237,
    })
    expect(ubBytes.byteLength).toBe(SIZEOF_OFFCHAIN_UPDATE_BENEFICIARY)
    expect(ubBytes.byteLength).toBe(56)
    const ubDecoded = tryDecodeOffchainAnchor(ubBytes)
    expect(ubDecoded?.opcode).toBe(OffchainAnchorOpcode.UPDATE_BENEFICIARY)
    if (ubDecoded?.opcode === OffchainAnchorOpcode.UPDATE_BENEFICIARY) {
      expect(ubDecoded.newBeneficiaryCommitHex).toBe(bytesToHex(newCommit32, true))
      expect(ubDecoded.newKitCheckTagHex).toBe(bytesToHex(newTag4, true))
      expect(ubDecoded.vaultNonce).toBe(1n)
    }

    // 4. OP_CLAIM_INITIATE = 84B
    const ciBytes = encodeOffchainClaimInitiateAnchor({
      beneficiaryPublicKey32: heir.publicKey32,
      salt32,
      vaultNonce: 1n,
      anchorEpochHint: 241,
    })
    expect(ciBytes.byteLength).toBe(SIZEOF_OFFCHAIN_CLAIM_INITIATE)
    expect(ciBytes.byteLength).toBe(84)
    const ciDecoded = tryDecodeOffchainAnchor(ciBytes)
    expect(ciDecoded?.opcode).toBe(OffchainAnchorOpcode.CLAIM_INITIATE)
    if (ciDecoded?.opcode === OffchainAnchorOpcode.CLAIM_INITIATE) {
      expect(ciDecoded.beneficiaryIdentity).toBe(heir.identity)
      expect(ciDecoded.saltHex).toBe(bytesToHex(salt32, true))
      expect(ciDecoded.vaultNonce).toBe(1n)
    }

    // 5. OP_CLAIM_FINALIZE = 52B (txId <-> 32B digest round-trip)
    const sampleDigest32 = makeBytes(32, 0x33)
    const sampleTxId = publicKey32ToIdentity(sampleDigest32, true)
    expect(bytesToHex(txIdToDigest32(sampleTxId))).toBe(bytesToHex(sampleDigest32))

    const cfBytes = encodeOffchainClaimFinalizeAnchor({
      claimInitiateTxId: sampleTxId,
      vaultNonce: 1n,
      anchorEpochHint: 243,
    })
    expect(cfBytes.byteLength).toBe(SIZEOF_OFFCHAIN_CLAIM_FINALIZE)
    expect(cfBytes.byteLength).toBe(52)
    const cfDecoded = tryDecodeOffchainAnchor(cfBytes)
    expect(cfDecoded?.opcode).toBe(OffchainAnchorOpcode.CLAIM_FINALIZE)
    if (cfDecoded?.opcode === OffchainAnchorOpcode.CLAIM_FINALIZE) {
      expect(cfDecoded.claimInitiateTxId).toBe(sampleTxId)
      expect(cfDecoded.vaultNonce).toBe(1n)
    }

    // 6. OP_CANCEL_WITHDRAW = 20B
    const cwBytes = encodeOffchainCancelWithdrawAnchor({
      vaultNonce: 2n,
      anchorEpochHint: 244,
    })
    expect(cwBytes.byteLength).toBe(SIZEOF_OFFCHAIN_CANCEL_WITHDRAW)
    expect(cwBytes.byteLength).toBe(20)
    const cwDecoded = tryDecodeOffchainAnchor(cwBytes)
    expect(cwDecoded?.opcode).toBe(OffchainAnchorOpcode.CANCEL_WITHDRAW)
    if (cwDecoded?.opcode === OffchainAnchorOpcode.CANCEL_WITHDRAW) {
      expect(cwDecoded.vaultNonce).toBe(2n)
    }
  })

  it('safely returns null on malformed, non-QKeep, wrong-version, or out-of-range payloads', () => {
    expect(tryDecodeOffchainAnchor(new Uint8Array(0))).toBeNull()
    expect(tryDecodeOffchainAnchor(new Uint8Array(11))).toBeNull()
    expect(tryDecodeOffchainAnchor(makeBytes(64, 0x01))).toBeNull()

    const valid = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: makeBytes(32, 0x11),
      kitCheckTag4: makeBytes(4, 0x22),
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      anchorEpochHint: 235,
    })

    // Truncated by 1 byte
    expect(tryDecodeOffchainAnchor(valid.slice(0, 63))).toBeNull()

    // Unsupported major version (2)
    const badVer = new Uint8Array(valid)
    badVer[4] = 2
    expect(tryDecodeOffchainAnchor(badVer)).toBeNull()

    // Unknown opcode (0x99)
    const badOp = new Uint8Array(valid)
    badOp[5] = 0x99
    expect(tryDecodeOffchainAnchor(badOp)).toBeNull()

    // NULL_ID commitment hash
    const zeroCommit = new Uint8Array(valid)
    zeroCommit.fill(0, 12, 44)
    expect(tryDecodeOffchainAnchor(zeroCommit)).toBeNull()

    // Zero vaultNonce
    const zeroNonce = new Uint8Array(valid)
    zeroNonce.fill(0, 48, 56)
    expect(tryDecodeOffchainAnchor(zeroNonce)).toBeNull()

    // Out-of-bounds graceEpochs (1 < MIN_GRACE_EPOCHS)
    const badGrace = new Uint8Array(valid)
    badGrace[56] = 1
    badGrace[57] = 0
    expect(tryDecodeOffchainAnchor(badGrace)).toBeNull()

    // Non-zero extraGraceEpochs on plain HEARTBEAT
    const badExtra = new Uint8Array(valid)
    badExtra[62] = 3
    expect(tryDecodeOffchainAnchor(badExtra)).toBeNull()
  })

  it('normalizes inputData across Query V1 Base64 and Bob Hex without length collision', () => {
    for (const size of [20, 52, 56, 64, 84]) {
      const raw = makeBytes(size, size)
      const asB64 = bytesToBase64(raw)
      const asHex = bytesToHex(raw, false)
      const as0xHex = `0x${asHex}`

      expect(bytesToHex(decodeRpcInputData(asB64, size))).toBe(asHex)
      expect(bytesToHex(decodeRpcInputData(asHex, size))).toBe(asHex)
      expect(bytesToHex(decodeRpcInputData(as0xHex, size))).toBe(asHex)
    }

    expect(decodeRpcInputData('', 0).byteLength).toBe(0)
    // Length mismatch returns empty buffer so decoder drops malformed response cleanly
    expect(decodeRpcInputData(bytesToBase64(makeBytes(20, 1)), 64).byteLength).toBe(0)
  })

  it('verifies real SchnorrQ signatures on archived transactions and rejects tampered fields', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const payload = encodeOffchainHeartbeatAnchor({
      beneficiaryCommitHash32: makeBytes(32, 0x42),
      kitCheckTag4: makeBytes(4, 0x99),
      vaultNonce: 1n,
      graceEpochs: 4,
      nudgeEpochs: 2,
      challengeEpochs: 2,
      anchorEpochHint: 235,
    })

    const signed = await buildAndSignQubicTransaction({
      seedInput: PRINCIPAL_SEED,
      destinationPublicKey32: principal.publicKey32,
      amount: 0n,
      tick: 34_150_220,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputBytes: payload,
    })
    const rawSig64 = signed.signedTx.slice(signed.signedTx.byteLength - 64)

    // Decode signature from both Base64 and Hex
    const sigFromB64 = decodeRpcSignature64(bytesToBase64(rawSig64))
    const sigFromHex = decodeRpcSignature64(`0x${bytesToHex(rawSig64)}`)
    expect(sigFromB64).not.toBeNull()
    expect(bytesToHex(sigFromB64!)).toBe(bytesToHex(sigFromHex!))

    const archivedRecord = {
      hash: signed.txId,
      source: principal.identity,
      destination: principal.identity,
      amountQu: 0n,
      tickNumber: 34_150_220,
      timestampMs: 1_719_842_400_000,
      inputType: QKEEP_OFFCHAIN_INPUT_TYPE,
      inputSize: payload.byteLength,
      inputBytes: payload,
      signature64: sigFromB64,
      moneyFlew: false,
    }

    expect(verifyArchivedTxSignature(archivedRecord)).toBe(true)

    // Omitted signature returns null (indeterminate)
    expect(verifyArchivedTxSignature({ ...archivedRecord, signature64: null })).toBeNull()

    // Tampered tick or payload fails cryptographic verification
    expect(verifyArchivedTxSignature({ ...archivedRecord, tickNumber: 34_150_221 })).toBe(false)
    const tamperedPayload = new Uint8Array(payload)
    tamperedPayload[56] = 10
    expect(verifyArchivedTxSignature({ ...archivedRecord, inputBytes: tamperedPayload })).toBe(
      false,
    )
  })
})
