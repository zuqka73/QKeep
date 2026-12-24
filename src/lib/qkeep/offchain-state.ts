import { computeHeirCommitHash } from '../crypto/k12'
import { isNullPublicKey32, publicKey32ToIdentity } from '../crypto/qubic-keys'
import { bytesToHex } from '../encoding'
import { txIdToDigest32 } from './offchain-anchor'
import {
  HOURS_PER_EPOCH,
  NUDGE_MIN_TICK_SPACING,
  VaultState,
  type VaultStateCode,
} from './constants'
import {
  OffchainAnchorFlags,
  OffchainAnchorOpcode,
  type OffchainAnchorOpcodeValue,
  type OffchainAnchorStatus,
  type ProcessedTickInterval,
  type ReconcileOffchainParams,
  type VaultView,
  type VerifiedOffchainEvent,
} from './offchain-types'

const DEFAULT_TICKS_PER_EPOCH_ESTIMATE = 604_800 // ~7 days at ~1s/tick

interface MergedEpochSpan {
  epoch: number
  firstTick: number
  lastTick: number
}

function mergeIntervalsByEpoch(intervals: readonly ProcessedTickInterval[]): MergedEpochSpan[] {
  if (intervals.length === 0) return []
  const byEpoch = new Map<number, MergedEpochSpan>()
  for (const item of intervals) {
    if (
      !Number.isFinite(item.epoch) ||
      item.epoch <= 0 ||
      item.firstTick <= 0 ||
      item.lastTick < item.firstTick
    ) {
      continue
    }
    const existing = byEpoch.get(item.epoch)
    if (!existing) {
      byEpoch.set(item.epoch, {
        epoch: item.epoch,
        firstTick: item.firstTick,
        lastTick: item.lastTick,
      })
    } else {
      if (item.firstTick < existing.firstTick) existing.firstTick = item.firstTick
      if (item.lastTick > existing.lastTick) existing.lastTick = item.lastTick
    }
  }
  return Array.from(byEpoch.values()).sort((a, b) => a.firstTick - b.firstTick)
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= (a[i]! ^ b[i]!) & 0xff
  }
  return diff === 0
}

/**
 * Binary-searches merged epoch intervals (`firstTick <= tick <= lastTick`) to resolve the exact
 * Qubic epoch of `tick`. Falls back to `liveEpoch` when `tick >= liveEpochInitialTick`.
 */
export function resolveEpochForTick(
  tick: number,
  intervals: readonly ProcessedTickInterval[],
  liveEpoch?: number,
  liveEpochInitialTick?: number,
): number | null {
  if (!Number.isFinite(tick) || tick <= 0) return null

  const merged = mergeIntervalsByEpoch(intervals)
  let lo = 0
  let hi = merged.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const span = merged[mid]!
    if (tick < span.firstTick) {
      hi = mid - 1
    } else if (tick > span.lastTick) {
      lo = mid + 1
    } else {
      return span.epoch
    }
  }

  if (
    liveEpoch !== undefined &&
    liveEpoch > 0 &&
    liveEpochInitialTick !== undefined &&
    liveEpochInitialTick > 0 &&
    tick >= liveEpochInitialTick
  ) {
    return liveEpoch
  }

  if (merged.length > 0 && liveEpoch !== undefined && liveEpoch > 0) {
    const tail = merged[merged.length - 1]!
    if (tail.epoch === liveEpoch && tick >= tail.firstTick) {
      return liveEpoch
    }
  }

  return null
}

/**
 * Optional intra-epoch remaining-hours estimator (`OFFCHAIN_SPEC.md` §2.3.2) for smooth
 * `<= 72h` crimson countdowns during the final epoch before `effectiveGraceDeadlineEpoch`.
 */
export function computeIntraEpochRemainingHours(params: {
  effectiveGraceDeadlineEpoch: number
  currentEpoch: number
  currentTick: number
  currentEpochInitialTick?: number
  intervals?: readonly ProcessedTickInterval[]
}): number | undefined {
  const {
    effectiveGraceDeadlineEpoch,
    currentEpoch,
    currentTick,
    currentEpochInitialTick,
    intervals = [],
  } = params
  if (
    currentEpoch <= 0 ||
    currentTick <= 0 ||
    !currentEpochInitialTick ||
    currentEpochInitialTick <= 0 ||
    currentTick < currentEpochInitialTick
  ) {
    return undefined
  }

  const merged = mergeIntervalsByEpoch(intervals).filter((s) => s.epoch < currentEpoch)
  const recent = merged.slice(-4)
  const avgTicksPerEpoch =
    recent.length > 0
      ? recent.reduce((acc, s) => acc + Math.max(1, s.lastTick - s.firstTick + 1), 0) /
        recent.length
      : DEFAULT_TICKS_PER_EPOCH_ESTIMATE

  const fraction = Math.min(
    0.99,
    Math.max(0, (currentTick - currentEpochInitialTick) / Math.max(1, avgTicksPerEpoch)),
  )
  return Math.max(0, (effectiveGraceDeadlineEpoch - currentEpoch - fraction) * HOURS_PER_EPOCH)
}

/**
 * Deterministic 3-stage nudge progress calculator once `currentEpoch >= effectiveGraceDeadlineEpoch`,
 * mirroring `vendor/QKeep.h:849-869` (`NUDGE_MIN_TICK_SPACING = 175_000`).
 */
export function deriveOffchainNudgeProgress(params: {
  effectiveGraceDeadlineEpoch: number
  nudgeEpochs: number
  currentEpoch: number
  currentTick: number
  intervals: readonly ProcessedTickInterval[]
  currentEpochInitialTick?: number
}): {
  nudgeCount: 1 | 2 | 3
  lastNudgeEpoch: number
  lastNudgeTick: number
} {
  const {
    effectiveGraceDeadlineEpoch,
    nudgeEpochs,
    currentEpoch,
    currentTick,
    intervals,
    currentEpochInitialTick,
  } = params
  const merged = mergeIntervalsByEpoch(intervals)
  const spanForEpoch = (ep: number) => merged.find((s) => s.epoch === ep)

  const graceSpan = spanForEpoch(effectiveGraceDeadlineEpoch)
  const graceStartTick =
    graceSpan?.firstTick ??
    (currentEpoch === effectiveGraceDeadlineEpoch &&
    currentEpochInitialTick &&
    currentEpochInitialTick > 0
      ? currentEpochInitialTick
      : currentTick)

  const ticksSinceGraceStart = Math.max(0, currentTick - graceStartTick)

  if (nudgeEpochs <= 1) {
    if (
      currentEpoch >= effectiveGraceDeadlineEpoch + 1 ||
      ticksSinceGraceStart >= 2 * NUDGE_MIN_TICK_SPACING
    ) {
      return {
        nudgeCount: 3,
        lastNudgeEpoch: Math.max(effectiveGraceDeadlineEpoch, currentEpoch),
        lastNudgeTick: Math.min(currentTick, graceStartTick + 2 * NUDGE_MIN_TICK_SPACING),
      }
    }
    if (ticksSinceGraceStart >= NUDGE_MIN_TICK_SPACING) {
      return {
        nudgeCount: 2,
        lastNudgeEpoch: effectiveGraceDeadlineEpoch,
        lastNudgeTick: graceStartTick + NUDGE_MIN_TICK_SPACING,
      }
    }
    return {
      nudgeCount: 1,
      lastNudgeEpoch: effectiveGraceDeadlineEpoch,
      lastNudgeTick: graceStartTick,
    }
  }

  // nudgeEpochs >= 2 (mirrors QKeep.h lines 849-869)
  if (currentEpoch >= effectiveGraceDeadlineEpoch + 1) {
    const nextSpan = spanForEpoch(effectiveGraceDeadlineEpoch + 1)
    const stage3Tick =
      nextSpan?.firstTick ??
      (currentEpoch === effectiveGraceDeadlineEpoch + 1 &&
      currentEpochInitialTick &&
      currentEpochInitialTick > 0
        ? currentEpochInitialTick
        : Math.min(currentTick, graceStartTick + 3 * NUDGE_MIN_TICK_SPACING))
    return {
      nudgeCount: 3,
      lastNudgeEpoch: effectiveGraceDeadlineEpoch + 1,
      lastNudgeTick: stage3Tick,
    }
  }

  if (ticksSinceGraceStart >= 2 * NUDGE_MIN_TICK_SPACING) {
    return {
      nudgeCount: 2,
      lastNudgeEpoch: effectiveGraceDeadlineEpoch,
      lastNudgeTick: graceStartTick + 2 * NUDGE_MIN_TICK_SPACING,
    }
  }

  return {
    nudgeCount: 1,
    lastNudgeEpoch: effectiveGraceDeadlineEpoch,
    lastNudgeTick: graceStartTick,
  }
}

interface MutableOffchainRecord {
  found: boolean
  state: VaultStateCode
  vaultNonce: bigint
  createdEpoch: number
  createdTick: number
  lastHeartbeatEpoch: number
  lastLivenessTxId: string | null
  lastLivenessTick: number
  graceEpochs: number
  extraGraceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  activeCommitHash32: Uint8Array
  kitCheckTag4: Uint8Array | null
  hasKitPassphraseHint: boolean
  pendingCommitHash32: Uint8Array
  pendingKitCheckTag4: Uint8Array | null
  pendingActivationEpoch: number
  claimInitiatedEpoch: number
  claimInitiateTick: number
  claimInitiateTxId: string | null
  claimFinalizeTxId: string | null
  revealedBeneficiary32: Uint8Array
  hasPendingOverlayEffect: boolean
}

function effectiveGraceDeadline(rec: MutableOffchainRecord): number {
  return rec.lastHeartbeatEpoch + rec.graceEpochs + rec.extraGraceEpochs
}

function claimOpenEpoch(rec: MutableOffchainRecord): number {
  return effectiveGraceDeadline(rec) + rec.nudgeEpochs
}

function promotePendingBeneficiaryIfMatured(rec: MutableOffchainRecord, evalEpoch: number): void {
  if (rec.pendingActivationEpoch === 0 || isNullPublicKey32(rec.pendingCommitHash32)) {
    return
  }
  const graceEnd = effectiveGraceDeadline(rec)
  if (
    (rec.state === VaultState.ALIVE || rec.state === VaultState.NUDGING) &&
    evalEpoch >= rec.pendingActivationEpoch &&
    rec.pendingActivationEpoch <= graceEnd
  ) {
    rec.activeCommitHash32 = rec.pendingCommitHash32
    rec.kitCheckTag4 = rec.pendingKitCheckTag4
    rec.pendingCommitHash32 = new Uint8Array(32)
    rec.pendingKitCheckTag4 = null
    rec.pendingActivationEpoch = 0
    return
  }
  if (evalEpoch >= graceEnd && rec.pendingActivationEpoch > graceEnd) {
    rec.pendingCommitHash32 = new Uint8Array(32)
    rec.pendingKitCheckTag4 = null
    rec.pendingActivationEpoch = 0
  }
}

function sameTickOpcodeRank(opcode: OffchainAnchorOpcodeValue): number {
  // Principal liveness / cancellation sorts AFTER claim-initiate on identical tick so veto wins ties (§2.5)
  switch (opcode) {
    case OffchainAnchorOpcode.CLAIM_INITIATE:
      return 1
    case OffchainAnchorOpcode.CLAIM_FINALIZE:
      return 2
    case OffchainAnchorOpcode.UPDATE_BENEFICIARY:
      return 3
    case OffchainAnchorOpcode.HEARTBEAT:
    case OffchainAnchorOpcode.EXTEND_GRACE:
      return 4
    case OffchainAnchorOpcode.CANCEL_WITHDRAW:
      return 5
  }
}

function deduplicateAndSortEvents(
  events: readonly VerifiedOffchainEvent[],
  principalIdentity: string,
): VerifiedOffchainEvent[] {
  const byHash = new Map<string, VerifiedOffchainEvent>()
  for (const ev of events) {
    if (ev.sourceIdentity !== principalIdentity) continue
    if (ev.signatureVerified === false) continue
    if (ev.epoch <= 0 || ev.tickNumber <= 0) continue

    const key = ev.txId.trim().toLowerCase()
    const existing = byHash.get(key)
    // Confirmed event supersedes optimistic pending duplicate
    if (!existing || (existing.isOptimisticPending && !ev.isOptimisticPending)) {
      byHash.set(key, ev)
    }
  }

  return Array.from(byHash.values()).sort((a, b) => {
    if (a.tickNumber !== b.tickNumber) return a.tickNumber - b.tickNumber
    const rankDiff = sameTickOpcodeRank(a.anchor.opcode) - sameTickOpcodeRank(b.anchor.opcode)
    if (rankDiff !== 0) return rankDiff
    return a.txId.localeCompare(b.txId)
  })
}

/**
 * Pure fold over chronologically sorted `VerifiedOffchainEvent[]` + current chain clock.
 * Produces a complete `VaultView` compatible with `evaluateVaultDeadline`.
 */
export function reconcileOffchainVaultState(params: ReconcileOffchainParams): VaultView {
  const cleanPrincipal = params.principalIdentity.trim()
  const sortedEvents = deduplicateAndSortEvents(params.events, cleanPrincipal)

  const rec: MutableOffchainRecord = {
    found: false,
    state: VaultState.EMPTY,
    vaultNonce: 0n,
    createdEpoch: 0,
    createdTick: 0,
    lastHeartbeatEpoch: 0,
    lastLivenessTxId: null,
    lastLivenessTick: 0,
    graceEpochs: 0,
    extraGraceEpochs: 0,
    nudgeEpochs: 0,
    challengeEpochs: 0,
    activeCommitHash32: new Uint8Array(32),
    kitCheckTag4: null,
    hasKitPassphraseHint: false,
    pendingCommitHash32: new Uint8Array(32),
    pendingKitCheckTag4: null,
    pendingActivationEpoch: 0,
    claimInitiatedEpoch: 0,
    claimInitiateTick: 0,
    claimInitiateTxId: null,
    claimFinalizeTxId: null,
    revealedBeneficiary32: new Uint8Array(32),
    hasPendingOverlayEffect: false,
  }

  for (const ev of sortedEvents) {
    if (rec.found) {
      promotePendingBeneficiaryIfMatured(rec, ev.epoch)
    }

    const { anchor } = ev
    switch (anchor.opcode) {
      case OffchainAnchorOpcode.HEARTBEAT:
      case OffchainAnchorOpcode.EXTEND_GRACE: {
        if (ev.destinationIdentity !== cleanPrincipal) break

        if (
          !rec.found ||
          rec.state === VaultState.EMPTY ||
          rec.state === VaultState.CLAIMED ||
          rec.state === VaultState.VETOED_RESET
        ) {
          const nextNonce = rec.vaultNonce + 1n
          rec.found = true
          rec.state = VaultState.ALIVE
          rec.vaultNonce = anchor.vaultNonce >= nextNonce ? anchor.vaultNonce : nextNonce
          rec.createdEpoch = ev.epoch
          rec.createdTick = ev.tickNumber
          rec.lastHeartbeatEpoch = ev.epoch
          rec.lastLivenessTxId = ev.txId
          rec.lastLivenessTick = ev.tickNumber
          rec.graceEpochs = anchor.graceEpochs
          rec.nudgeEpochs = anchor.nudgeEpochs
          rec.challengeEpochs = anchor.challengeEpochs
          rec.extraGraceEpochs =
            anchor.opcode === OffchainAnchorOpcode.EXTEND_GRACE ? anchor.extraGraceEpochs : 0
          rec.activeCommitHash32 = new Uint8Array(anchor.beneficiaryCommitHash32)
          rec.kitCheckTag4 = new Uint8Array(anchor.kitCheckTag4)
          rec.hasKitPassphraseHint =
            (anchor.flags & OffchainAnchorFlags.HAS_KIT_PASSPHRASE) !== 0
          rec.pendingCommitHash32 = new Uint8Array(32)
          rec.pendingKitCheckTag4 = null
          rec.pendingActivationEpoch = 0
          rec.claimInitiatedEpoch = 0
          rec.claimInitiateTick = 0
          rec.claimInitiateTxId = null
          rec.claimFinalizeTxId = null
          rec.revealedBeneficiary32 = new Uint8Array(32)
          if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
          break
        }

        if (anchor.vaultNonce !== rec.vaultNonce) break
        // Mirror QKeep.h:678 — extendGrace is disallowed during STATE_CLAIMABLE (use HEARTBEAT veto)
        if (
          anchor.opcode === OffchainAnchorOpcode.EXTEND_GRACE &&
          rec.state === VaultState.CLAIMABLE
        ) {
          break
        }

        const oldGraceEnd = effectiveGraceDeadline(rec)
        if (
          rec.pendingActivationEpoch !== 0 &&
          (rec.state !== VaultState.ALIVE || ev.epoch >= oldGraceEnd)
        ) {
          rec.pendingCommitHash32 = new Uint8Array(32)
          rec.pendingKitCheckTag4 = null
          rec.pendingActivationEpoch = 0
        }

        rec.state = VaultState.ALIVE
        rec.lastHeartbeatEpoch = ev.epoch
        rec.lastLivenessTxId = ev.txId
        rec.lastLivenessTick = ev.tickNumber
        rec.graceEpochs = anchor.graceEpochs
        rec.nudgeEpochs = anchor.nudgeEpochs
        rec.challengeEpochs = anchor.challengeEpochs
        rec.extraGraceEpochs =
          anchor.opcode === OffchainAnchorOpcode.EXTEND_GRACE ? anchor.extraGraceEpochs : 0
        rec.claimInitiatedEpoch = 0
        rec.claimInitiateTick = 0
        rec.claimInitiateTxId = null
        rec.revealedBeneficiary32 = new Uint8Array(32)
        if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
        break
      }

      case OffchainAnchorOpcode.UPDATE_BENEFICIARY: {
        if (ev.destinationIdentity !== cleanPrincipal) break
        if (!rec.found || rec.state !== VaultState.ALIVE) break
        if (anchor.vaultNonce !== rec.vaultNonce) break
        if (ev.epoch >= effectiveGraceDeadline(rec)) break

        const delayEpochs = Math.max(1, Math.floor(rec.graceEpochs / 2))
        rec.pendingCommitHash32 = new Uint8Array(anchor.newBeneficiaryCommitHash32)
        rec.pendingKitCheckTag4 = new Uint8Array(anchor.newKitCheckTag4)
        rec.pendingActivationEpoch = ev.epoch + delayEpochs
        rec.hasKitPassphraseHint =
          (anchor.flags & OffchainAnchorFlags.HAS_KIT_PASSPHRASE) !== 0
        if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
        break
      }

      case OffchainAnchorOpcode.CLAIM_INITIATE: {
        if (ev.destinationIdentity !== cleanPrincipal) break
        if (!rec.found) break
        if (rec.state !== VaultState.ALIVE && rec.state !== VaultState.NUDGING) break
        if (anchor.vaultNonce !== rec.vaultNonce) break
        if (ev.epoch < claimOpenEpoch(rec)) break

        const computedCommit = computeHeirCommitHash(
          params.principalPublicKey32,
          anchor.beneficiaryPublicKey32,
          anchor.salt32,
        )
        if (!bytesEqual(computedCommit, rec.activeCommitHash32)) break

        rec.state = VaultState.CLAIMABLE
        rec.claimInitiatedEpoch = ev.epoch
        rec.claimInitiateTick = ev.tickNumber
        rec.claimInitiateTxId = ev.txId
        rec.revealedBeneficiary32 = new Uint8Array(anchor.beneficiaryPublicKey32)
        rec.pendingCommitHash32 = new Uint8Array(32)
        rec.pendingKitCheckTag4 = null
        rec.pendingActivationEpoch = 0
        if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
        break
      }

      case OffchainAnchorOpcode.CLAIM_FINALIZE: {
        if (!rec.found || rec.state !== VaultState.CLAIMABLE) break
        if (anchor.vaultNonce !== rec.vaultNonce) break
        if (ev.epoch < rec.claimInitiatedEpoch + rec.challengeEpochs) break
        // A 0-Qu finalize cannot legitimately empty anything — ignore it (was flipping
        // state to CLAIMED with balance still stranded at the vault address).
        if (ev.amountQu <= 0n) break
        // Bind the finalize to the recorded initiate: the anchor's 32B digest must match
        // the digest of the initiate txId we stored, so a stale/vetoed initiate's
        // finalize cannot be replayed in a later window for the same nonce.
        if (rec.claimInitiateTxId) {
          const expectedDigest = txIdToDigest32(rec.claimInitiateTxId)
          if (!bytesEqual(expectedDigest, anchor.claimInitiateTxDigest32)) break
        }
        const expectedDest = publicKey32ToIdentity(rec.revealedBeneficiary32)
        if (ev.destinationIdentity !== expectedDest) break
        if (ev.amountQu > 0n && ev.moneyFlew === false) break

        rec.state = VaultState.CLAIMED
        rec.claimFinalizeTxId = ev.txId
        if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
        break
      }

      case OffchainAnchorOpcode.CANCEL_WITHDRAW: {
        if (!rec.found) break
        if (
          rec.state !== VaultState.ALIVE &&
          rec.state !== VaultState.NUDGING &&
          rec.state !== VaultState.CLAIMABLE
        ) {
          break
        }
        if (anchor.vaultNonce !== rec.vaultNonce) break
        if (ev.amountQu > 0n && ev.moneyFlew === false) break

        rec.state = VaultState.VETOED_RESET
        rec.extraGraceEpochs = 0
        rec.pendingCommitHash32 = new Uint8Array(32)
        rec.pendingKitCheckTag4 = null
        rec.pendingActivationEpoch = 0
        rec.claimInitiatedEpoch = 0
        rec.claimInitiateTick = 0
        rec.claimInitiateTxId = null
        rec.revealedBeneficiary32 = new Uint8Array(32)
        if (ev.isOptimisticPending) rec.hasPendingOverlayEffect = true
        break
      }
    }
  }

  if (!rec.found) {
    const zero32 = new Uint8Array(32)
    const zeroHex = bytesToHex(zero32, true)
    return {
      mode: 'offchain',
      found: false,
      state: VaultState.EMPTY,
      vaultNonce: 0n,
      balanceQu: 0n,
      createdEpoch: 0,
      lastHeartbeatEpoch: 0,
      graceEpochs: 0,
      extraGraceEpochs: 0,
      nudgeEpochs: 0,
      challengeEpochs: 0,
      effectiveGraceDeadlineEpoch: 0,
      claimOpenEpoch: 0,
      claimFinalizeEpoch: 0,
      nudgeCount: 0,
      lastNudgeEpoch: 0,
      lastNudgeTick: 0,
      activeBeneficiaryCommitHash32: zero32,
      activeBeneficiaryCommitHex: zeroHex,
      pendingBeneficiaryCommitHash32: new Uint8Array(32),
      pendingBeneficiaryCommitHex: zeroHex,
      hasPendingBeneficiary: false,
      pendingBeneficiaryActivationEpoch: 0,
      revealedBeneficiary32: new Uint8Array(32),
      revealedBeneficiaryIdentity: null,
      provenance: {
        mode: 'offchain',
        anchorStatus: 'no-vault',
        createdTick: 0,
        lastLivenessTxId: null,
        lastLivenessTick: 0,
        kitCheckTagHex: null,
        pendingKitCheckTagHex: null,
        hasKitPassphraseHint: false,
        claimInitiateTxId: null,
        claimInitiateTick: 0,
        claimFinalizeTxId: null,
        archiverProcessedTick: params.archiverProcessedTick,
        liveTick: params.currentTick,
        droppedPendingTxIds: [...(params.droppedPendingTxIds ?? [])],
      },
    }
  }

  // Final clock evaluation at (currentEpoch, currentTick)
  if (params.currentEpoch > 0) {
    promotePendingBeneficiaryIfMatured(rec, params.currentEpoch)
    if (rec.pendingActivationEpoch !== 0 && params.currentEpoch >= effectiveGraceDeadline(rec)) {
      rec.pendingCommitHash32 = new Uint8Array(32)
      rec.pendingKitCheckTag4 = null
      rec.pendingActivationEpoch = 0
    }
  }

  const effGraceEpoch = effectiveGraceDeadline(rec)
  const openEpoch = claimOpenEpoch(rec)

  let finalState = rec.state
  let nudgeCount = 0
  let lastNudgeEpoch = 0
  let lastNudgeTick = 0

  if (finalState === VaultState.ALIVE && params.currentEpoch >= effGraceEpoch) {
    finalState = VaultState.NUDGING
    const nudge = deriveOffchainNudgeProgress({
      effectiveGraceDeadlineEpoch: effGraceEpoch,
      nudgeEpochs: rec.nudgeEpochs,
      currentEpoch: params.currentEpoch,
      currentTick: params.currentTick,
      intervals: params.intervals,
      currentEpochInitialTick: params.currentEpochInitialTick,
    })
    nudgeCount = nudge.nudgeCount
    lastNudgeEpoch = nudge.lastNudgeEpoch
    lastNudgeTick = nudge.lastNudgeTick
  }

  const finalizeEpoch =
    finalState === VaultState.CLAIMABLE ? rec.claimInitiatedEpoch + rec.challengeEpochs : 0

  const hasPendingBeneficiary =
    rec.pendingActivationEpoch !== 0 && !isNullPublicKey32(rec.pendingCommitHash32)
  const showRevealed =
    (finalState === VaultState.CLAIMABLE || finalState === VaultState.CLAIMED) &&
    !isNullPublicKey32(rec.revealedBeneficiary32)

  const balanceQu =
    finalState === VaultState.CLAIMED || finalState === VaultState.VETOED_RESET
      ? 0n
      : params.liveBalanceQu

  let anchorStatus: OffchainAnchorStatus = 'anchored'
  if (rec.hasPendingOverlayEffect) {
    anchorStatus = 'pending-confirmation'
  } else if (
    params.currentTick > 0 &&
    params.archiverProcessedTick > 0 &&
    params.currentTick - params.archiverProcessedTick > 120
  ) {
    anchorStatus = 'archive-lagging'
  }

  const revealedCopy = showRevealed
    ? new Uint8Array(rec.revealedBeneficiary32)
    : new Uint8Array(32)

  return {
    mode: 'offchain',
    found: true,
    state: finalState,
    vaultNonce: rec.vaultNonce,
    balanceQu,
    createdEpoch: rec.createdEpoch,
    lastHeartbeatEpoch: rec.lastHeartbeatEpoch,
    graceEpochs: rec.graceEpochs,
    extraGraceEpochs: rec.extraGraceEpochs,
    nudgeEpochs: rec.nudgeEpochs,
    challengeEpochs: rec.challengeEpochs,
    effectiveGraceDeadlineEpoch: effGraceEpoch,
    claimOpenEpoch: openEpoch,
    claimFinalizeEpoch: finalizeEpoch,
    nudgeCount,
    lastNudgeEpoch,
    lastNudgeTick,
    activeBeneficiaryCommitHash32: new Uint8Array(rec.activeCommitHash32),
    activeBeneficiaryCommitHex: bytesToHex(rec.activeCommitHash32, true),
    pendingBeneficiaryCommitHash32: new Uint8Array(rec.pendingCommitHash32),
    pendingBeneficiaryCommitHex: bytesToHex(rec.pendingCommitHash32, true),
    hasPendingBeneficiary,
    pendingBeneficiaryActivationEpoch: rec.pendingActivationEpoch,
    revealedBeneficiary32: revealedCopy,
    revealedBeneficiaryIdentity: showRevealed ? publicKey32ToIdentity(revealedCopy) : null,
    provenance: {
      mode: 'offchain',
      anchorStatus,
      createdTick: rec.createdTick,
      lastLivenessTxId: rec.lastLivenessTxId,
      lastLivenessTick: rec.lastLivenessTick,
      kitCheckTagHex: rec.kitCheckTag4 ? bytesToHex(rec.kitCheckTag4, true) : null,
      pendingKitCheckTagHex: rec.pendingKitCheckTag4
        ? bytesToHex(rec.pendingKitCheckTag4, true)
        : null,
      hasKitPassphraseHint: rec.hasKitPassphraseHint,
      claimInitiateTxId: rec.claimInitiateTxId,
      claimInitiateTick: rec.claimInitiateTick,
      claimFinalizeTxId: rec.claimFinalizeTxId,
      archiverProcessedTick: params.archiverProcessedTick,
      liveTick: params.currentTick,
      droppedPendingTxIds: [...(params.droppedPendingTxIds ?? [])],
    },
  }
}
