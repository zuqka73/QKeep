import { describe, expect, it } from 'vitest'
import { computeHeirCommitHash } from '../lib/crypto/k12'
import { deriveAccountFromSeedInput, publicKey32ToIdentity } from '../lib/crypto/qubic-keys'
import { BADGE_COLORS, evaluateVaultDeadline } from '../lib/monitor/deadline'
import { VaultState } from '../lib/qkeep/constants'
import {
  computeKitCheckTag4,
  encodeOffchainCancelWithdrawAnchor,
  encodeOffchainClaimFinalizeAnchor,
  encodeOffchainClaimInitiateAnchor,
  encodeOffchainExtendGraceAnchor,
  encodeOffchainHeartbeatAnchor,
  encodeOffchainUpdateBeneficiaryAnchor,
  tryDecodeOffchainAnchor,
} from '../lib/qkeep/offchain-anchor'
import {
  computeIntraEpochRemainingHours,
  reconcileOffchainVaultState,
  resolveEpochForTick,
} from '../lib/qkeep/offchain-state'
import {
  type ProcessedTickInterval,
  type VerifiedOffchainEvent,
} from '../lib/qkeep/offchain-types'

const PRINCIPAL_SEED = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'
const HEIR_1_SEED = 'bcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcd'
const HEIR_2_SEED = 'cdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcde'
const STRANGER_SEED = 'defghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdef'

function makeSalt(seedByte: number): Uint8Array {
  const b = new Uint8Array(32)
  for (let i = 0; i < 32; i++) b[i] = (seedByte + i) & 0xff
  return b
}

function makeTxId(index: number): string {
  const d = new Uint8Array(32)
  d[0] = (index & 0xff) || 1
  d[1] = ((index >> 8) & 0xff) + 1
  return publicKey32ToIdentity(d, true)
}

function makeIntervals(startEpoch: number, count: number): ProcessedTickInterval[] {
  const list: ProcessedTickInterval[] = []
  for (let i = 0; i < count; i++) {
    const epoch = startEpoch + i
    const firstTick = 30_000_000 + i * 600_000
    list.push({
      epoch,
      firstTick,
      lastTick: firstTick + 599_999,
    })
  }
  return list
}

function mkEvent(params: {
  idx: number
  source: string
  destination?: string
  amountQu?: bigint
  tickNumber: number
  epoch: number
  payload: Uint8Array
  moneyFlew?: boolean | null
  signatureVerified?: boolean
  isOptimisticPending?: boolean
}): VerifiedOffchainEvent {
  const anchor = tryDecodeOffchainAnchor(params.payload)
  if (!anchor) throw new Error('Test payload failed to decode')
  return {
    txId: makeTxId(params.idx),
    sourceIdentity: params.source,
    destinationIdentity: params.destination ?? params.source,
    amountQu: params.amountQu ?? 0n,
    tickNumber: params.tickNumber,
    epoch: params.epoch,
    moneyFlew: params.moneyFlew ?? false,
    signatureVerified: params.signatureVerified ?? true,
    isOptimisticPending: params.isOptimisticPending ?? false,
    anchor,
  }
}

describe('Off-Chain State Machine Reconciliation, Timer Arithmetic & Cold-Start Fixtures', () => {
  const intervals = makeIntervals(230, 30) // Ep 230..259

  it('resolves tick numbers across split same-epoch intervals and live head ticks', () => {
    const splitIntervals: ProcessedTickInterval[] = [
      { epoch: 235, firstTick: 33_000_000, lastTick: 33_199_999 },
      { epoch: 235, firstTick: 33_200_500, lastTick: 33_599_999 }, // mid-epoch restart gap
      { epoch: 236, firstTick: 33_600_000, lastTick: 33_900_000 },
    ]
    expect(resolveEpochForTick(33_200_100, splitIntervals)).toBe(235)
    expect(resolveEpochForTick(33_750_000, splitIntervals)).toBe(236)
    // Live tick ahead of archiver lastTick within epoch 237
    expect(resolveEpochForTick(34_200_050, splitIntervals, 237, 34_200_000)).toBe(237)
    expect(resolveEpochForTick(10_000, splitIntervals)).toBeNull()
  })

  it('returns EMPTY (NO VAULT) when address has balance and no QKP1 anchors', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const view = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [],
      currentEpoch: 235,
      currentTick: 33_010_000,
      liveBalanceQu: 5_000_000_000n,
      archiverProcessedTick: 33_009_995,
      intervals,
    })

    expect(view.found).toBe(false)
    expect(view.state).toBe(VaultState.EMPTY)
    expect(view.provenance.mode).toBe('offchain')
    if (view.provenance.mode === 'offchain') {
      expect(view.provenance.anchorStatus).toBe('no-vault')
    }
    const dl = evaluateVaultDeadline({ vault: view, currentEpoch: 235 })
    expect(dl.urgency).toBe('inactive')
    expect(dl.headline).toBe('NO VAULT')
  })

  it('reconciles cold start after a 6-month offline gap + deterministic 1/3 -> 2/3 -> 3/3 nudges', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_1_SEED)
    const salt = makeSalt(0x21)
    const commit = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt)
    const tag4 = computeKitCheckTag4(commit, salt)

    // Anchored at Ep 231 (firstTick = 30,600,000), grace=4, nudge=2, challenge=2 -> graceEnd=235, claimOpen=237
    const hb = mkEvent({
      idx: 1,
      source: principal.identity,
      tickNumber: 30_600_100,
      epoch: 231,
      payload: encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commit,
        kitCheckTag4: tag4,
        vaultNonce: 1n,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        anchorEpochHint: 231,
      }),
    })

    // Healthy at Ep 232 (3 epochs = 21d left)
    const aliveView = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [hb],
      currentEpoch: 232,
      currentTick: 31_200_100,
      liveBalanceQu: 2_000_000_000n,
      archiverProcessedTick: 31_200_100,
      intervals,
    })
    expect(aliveView.state).toBe(VaultState.ALIVE)
    expect(aliveView.effectiveGraceDeadlineEpoch).toBe(235)
    expect(aliveView.claimOpenEpoch).toBe(237)
    expect(evaluateVaultDeadline({ vault: aliveView, currentEpoch: 232 }).badgeColor).toBe(
      BADGE_COLORS.healthy,
    )

    // Intra-epoch tick progress near end of Ep 234 (90% elapsed -> ~16.8h left <= 72h -> crimson!)
    const ep234Start = intervals.find((s) => s.epoch === 234)!.firstTick
    const remHours = computeIntraEpochRemainingHours({
      effectiveGraceDeadlineEpoch: 235,
      currentEpoch: 234,
      currentTick: ep234Start + 540_000,
      currentEpochInitialTick: ep234Start,
      intervals,
    })
    expect(remHours).toBeDefined()
    expect(remHours!).toBeLessThan(24)
    const nearExpiryDl = evaluateVaultDeadline({
      vault: aliveView,
      currentEpoch: 234,
      remainingHoursOverride: remHours,
    })
    expect(nearExpiryDl.urgency).toBe('critical')

    // Ep 235 start -> NUDGING 1/3
    const ep235Start = intervals.find((s) => s.epoch === 235)!.firstTick
    const nudge1 = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [hb],
      currentEpoch: 235,
      currentTick: ep235Start + 100,
      liveBalanceQu: 2_000_000_000n,
      archiverProcessedTick: ep235Start + 100,
      intervals,
    })
    expect(nudge1.state).toBe(VaultState.NUDGING)
    expect(nudge1.nudgeCount).toBe(1)

    // Ep 235 + 350,000 ticks (2 * NUDGE_MIN_TICK_SPACING) -> NUDGING 2/3
    const nudge2 = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [hb],
      currentEpoch: 235,
      currentTick: ep235Start + 350_000,
      liveBalanceQu: 2_000_000_000n,
      archiverProcessedTick: ep235Start + 350_000,
      intervals,
    })
    expect(nudge2.nudgeCount).toBe(2)

    // Cold start 20 epochs (~5 months) later at Ep 255 -> NUDGING 3/3
    const coldStart = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [hb],
      currentEpoch: 255,
      currentTick: intervals.find((s) => s.epoch === 255)!.firstTick + 500,
      liveBalanceQu: 2_000_000_000n,
      archiverProcessedTick: intervals.find((s) => s.epoch === 255)!.firstTick + 500,
      intervals,
    })
    expect(coldStart.state).toBe(VaultState.NUDGING)
    expect(coldStart.nudgeCount).toBe(3)

    // Verify 3 distinct desktop notification keys from unchanged evaluateVaultDeadline
    const keys = [
      evaluateVaultDeadline({ vault: nudge1, currentEpoch: 235 }).notificationKey,
      evaluateVaultDeadline({ vault: nudge2, currentEpoch: 235 }).notificationKey,
      evaluateVaultDeadline({ vault: coldStart, currentEpoch: 255 }).notificationKey,
    ]
    expect(keys).toEqual(['nudging:1:1', 'nudging:1:2', 'nudging:1:3'])
  })

  it('handles vacation mode (OP_EXTEND_GRACE) and delayed beneficiary promotion + expiry parity with QKeep.h', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir1 = await deriveAccountFromSeedInput(HEIR_1_SEED)
    const heir2 = await deriveAccountFromSeedInput(HEIR_2_SEED)
    const salt1 = makeSalt(0x11)
    const salt2 = makeSalt(0x22)
    const commit1 = computeHeirCommitHash(principal.publicKey32, heir1.publicKey32, salt1)
    const commit2 = computeHeirCommitHash(principal.publicKey32, heir2.publicKey32, salt2)
    const tag1 = computeKitCheckTag4(commit1, salt1)
    const tag2 = computeKitCheckTag4(commit2, salt2)

    // Create at Ep 231 with Vacation Mode (+6 extra epochs, grace=4 -> deadline=241)
    const evCreateVacation = mkEvent({
      idx: 1,
      source: principal.identity,
      tickNumber: 30_600_100,
      epoch: 231,
      payload: encodeOffchainExtendGraceAnchor({
        beneficiaryCommitHash32: commit1,
        kitCheckTag4: tag1,
        vaultNonce: 1n,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        extraGraceEpochs: 6,
        anchorEpochHint: 231,
      }),
    })

    // Rotate heir at Ep 235 (delay = floor(4/2) = 2 -> activates at Ep 237 <= 241)
    const evRotate = mkEvent({
      idx: 2,
      source: principal.identity,
      tickNumber: 33_000_100,
      epoch: 235,
      payload: encodeOffchainUpdateBeneficiaryAnchor({
        newBeneficiaryCommitHash32: commit2,
        newKitCheckTag4: tag2,
        vaultNonce: 1n,
        anchorEpochHint: 235,
      }),
    })

    // Before activation (Ep 236): commit1 still active, commit2 pending
    const prePromote = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreateVacation, evRotate],
      currentEpoch: 236,
      currentTick: 33_600_100,
      liveBalanceQu: 1_000_000_000n,
      archiverProcessedTick: 33_600_100,
      intervals,
    })
    expect(prePromote.effectiveGraceDeadlineEpoch).toBe(241)
    expect(prePromote.activeBeneficiaryCommitHex).toBe(
      computeHeirCommitHash(principal.publicKey32, heir1.publicKey32, salt1)
        .reduce((s, b) => s + b.toString(16).padStart(2, '0'), '')
        .toUpperCase(),
    )
    expect(prePromote.hasPendingBeneficiary).toBe(true)
    expect(prePromote.pendingBeneficiaryActivationEpoch).toBe(237)

    // Cold-start jump straight past offline gap to Ep 244 (claimOpen = 243): commit2 promoted!
    const postGap = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreateVacation, evRotate],
      currentEpoch: 244,
      currentTick: 38_400_100,
      liveBalanceQu: 1_000_000_000n,
      archiverProcessedTick: 38_400_100,
      intervals,
    })
    expect(postGap.hasPendingBeneficiary).toBe(false)
    expect(postGap.activeBeneficiaryCommitHash32).toEqual(commit2)

    // Negative expiry case: rotation scheduled at Ep 240 (activates 242 > graceEnd 241) expires if no heartbeat!
    const evLateRotate = mkEvent({
      idx: 3,
      source: principal.identity,
      tickNumber: 36_000_100,
      epoch: 240,
      payload: encodeOffchainUpdateBeneficiaryAnchor({
        newBeneficiaryCommitHash32: commit2,
        newKitCheckTag4: tag2,
        vaultNonce: 1n,
        anchorEpochHint: 240,
      }),
    })
    const expiredPending = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreateVacation, evLateRotate],
      currentEpoch: 243,
      currentTick: 37_800_100,
      liveBalanceQu: 1_000_000_000n,
      archiverProcessedTick: 37_800_100,
      intervals,
    })
    expect(expiredPending.hasPendingBeneficiary).toBe(false)
    expect(expiredPending.activeBeneficiaryCommitHash32).toEqual(commit1)
  })

  it('enforces 2-step claim (initiate -> VETO badge -> principal heartbeat veto OR finalize)', async () => {
    const principal = await deriveAccountFromSeedInput(PRINCIPAL_SEED)
    const heir = await deriveAccountFromSeedInput(HEIR_1_SEED)
    const stranger = await deriveAccountFromSeedInput(STRANGER_SEED)
    const salt = makeSalt(0x55)
    const wrongSalt = makeSalt(0x99)
    const commit = computeHeirCommitHash(principal.publicKey32, heir.publicKey32, salt)
    const tag = computeKitCheckTag4(commit, salt)

    // Ep 231: create (grace=2, nudge=1, challenge=2 -> graceEnd=233, claimOpen=234)
    const evCreate = mkEvent({
      idx: 1,
      source: principal.identity,
      tickNumber: 30_600_100,
      epoch: 231,
      payload: encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commit,
        kitCheckTag4: tag,
        vaultNonce: 1n,
        graceEpochs: 2,
        nudgeEpochs: 1,
        challengeEpochs: 2,
        anchorEpochHint: 231,
      }),
    })

    // Third-party incoming griefing tx (foreign source) at Ep 233 -> MUST NOT reset liveness
    const evForeignSpam = mkEvent({
      idx: 2,
      source: stranger.identity,
      destination: principal.identity,
      tickNumber: 31_800_100,
      epoch: 233,
      payload: encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commit,
        kitCheckTag4: tag,
        vaultNonce: 1n,
        graceEpochs: 2,
        nudgeEpochs: 1,
        challengeEpochs: 2,
        anchorEpochHint: 233,
      }),
    })

    // Too-early claim initiate at Ep 233 (< 234) -> ignored
    const evEarlyClaim = mkEvent({
      idx: 3,
      source: principal.identity,
      tickNumber: 31_800_200,
      epoch: 233,
      payload: encodeOffchainClaimInitiateAnchor({
        beneficiaryPublicKey32: heir.publicKey32,
        salt32: salt,
        vaultNonce: 1n,
        anchorEpochHint: 233,
      }),
    })

    // Wrong-salt claim initiate at Ep 234 -> ignored
    const evWrongSaltClaim = mkEvent({
      idx: 4,
      source: principal.identity,
      tickNumber: 32_400_100,
      epoch: 234,
      payload: encodeOffchainClaimInitiateAnchor({
        beneficiaryPublicKey32: heir.publicKey32,
        salt32: wrongSalt,
        vaultNonce: 1n,
        anchorEpochHint: 234,
      }),
    })

    // Valid claim initiate at Ep 234 -> CLAIMABLE (finalizeEligible = 236)
    const evValidInitiate = mkEvent({
      idx: 5,
      source: principal.identity,
      tickNumber: 32_400_200,
      epoch: 234,
      payload: encodeOffchainClaimInitiateAnchor({
        beneficiaryPublicKey32: heir.publicKey32,
        salt32: salt,
        vaultNonce: 1n,
        anchorEpochHint: 234,
      }),
    })

    const claimableView = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreate, evForeignSpam, evEarlyClaim, evWrongSaltClaim, evValidInitiate],
      currentEpoch: 235,
      currentTick: 33_000_500,
      liveBalanceQu: 9_000_000_000n,
      archiverProcessedTick: 33_000_500,
      intervals,
    })
    expect(claimableView.state).toBe(VaultState.CLAIMABLE)
    expect(claimableView.claimFinalizeEpoch).toBe(236)
    expect(claimableView.revealedBeneficiaryIdentity).toBe(heir.identity)
    const vetoBadge = evaluateVaultDeadline({ vault: claimableView, currentEpoch: 235 })
    expect(vetoBadge.badgeText).toBe('VETO')
    expect(vetoBadge.urgency).toBe('critical')

    // Branch A: Principal broadcasts emergency veto heartbeat at Ep 235 -> resets to ALIVE!
    const evPrincipalVeto = mkEvent({
      idx: 6,
      source: principal.identity,
      tickNumber: 33_000_900,
      epoch: 235,
      payload: encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commit,
        kitCheckTag4: tag,
        vaultNonce: 1n,
        graceEpochs: 2,
        nudgeEpochs: 1,
        challengeEpochs: 2,
        anchorEpochHint: 235,
      }),
    })
    // Stale finalize attempt at Ep 236 after veto -> ignored!
    const evFinalize = mkEvent({
      idx: 7,
      source: principal.identity,
      destination: heir.identity,
      amountQu: 9_000_000_000n,
      moneyFlew: true,
      tickNumber: 33_600_200,
      epoch: 236,
      payload: encodeOffchainClaimFinalizeAnchor({
        claimInitiateTxId: evValidInitiate.txId,
        vaultNonce: 1n,
        anchorEpochHint: 236,
      }),
    })

    const afterVeto = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreate, evValidInitiate, evPrincipalVeto, evFinalize],
      currentEpoch: 236,
      currentTick: 33_600_500,
      liveBalanceQu: 9_000_000_000n,
      archiverProcessedTick: 33_600_500,
      intervals,
    })
    expect(afterVeto.state).toBe(VaultState.ALIVE)
    expect(afterVeto.lastHeartbeatEpoch).toBe(235)
    expect(afterVeto.revealedBeneficiaryIdentity).toBeNull()

    // Branch B: No veto -> finalize at Ep 236 transitions to CLAIMED
    const afterClaim = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreate, evValidInitiate, evFinalize],
      currentEpoch: 236,
      currentTick: 33_600_500,
      liveBalanceQu: 0n,
      archiverProcessedTick: 33_600_500,
      intervals,
    })
    expect(afterClaim.state).toBe(VaultState.CLAIMED)
    expect(afterClaim.balanceQu).toBe(0n)

    // Re-opening vault after CANCEL_WITHDRAW increments vaultNonce to 2n
    const evCancel = mkEvent({
      idx: 8,
      source: principal.identity,
      tickNumber: 33_600_600,
      epoch: 236,
      payload: encodeOffchainCancelWithdrawAnchor({ vaultNonce: 1n, anchorEpochHint: 236 }),
    })
    const evReopen = mkEvent({
      idx: 9,
      source: principal.identity,
      tickNumber: 33_600_700,
      epoch: 236,
      payload: encodeOffchainHeartbeatAnchor({
        beneficiaryCommitHash32: commit,
        kitCheckTag4: tag,
        vaultNonce: 2n,
        graceEpochs: 4,
        nudgeEpochs: 2,
        challengeEpochs: 2,
        anchorEpochHint: 236,
      }),
    })
    const reopened = reconcileOffchainVaultState({
      principalIdentity: principal.identity,
      principalPublicKey32: principal.publicKey32,
      events: [evCreate, evPrincipalVeto, evCancel, evReopen],
      currentEpoch: 236,
      currentTick: 33_600_800,
      liveBalanceQu: 1_000_000n,
      archiverProcessedTick: 33_600_800,
      intervals,
    })
    expect(reopened.state).toBe(VaultState.ALIVE)
    expect(reopened.vaultNonce).toBe(2n)
  })
})
