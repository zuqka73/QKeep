/**
 * Shared max-tick broadcast retry (QKeep v0.1.5, audit MAJOR-1/MAJOR-3).
 *
 * Nodes reject a tx whose target tick is <= their head tick:
 *   "Target tick: X for the transaction should be greater than max tick: Y"
 * The endpoint-fallback loop retries OTHER endpoints with the SAME stale tx,
 * so all of them reject it and the send dies. This helper, on that specific
 * error, re-resolves a fresh tick, anchors monotonically ABOVE the node's
 * reported max tick (so a lagging tick-info feed can't stall the loop),
 * re-signs locally, and retries with a progressively larger buffer.
 *
 * Re-signing is double-spend safe: an HTTP 400 proves the rejected tick is
 * strictly in the past (<= head) and cannot execute, even for value-bearing
 * txs.
 */
import type { QKeepNetworkSettings, QKeepRpcClient } from '../rpc/client'

/** Total rebuild attempts allowed (broadcasts = rebuilds + 1). */
export const MAX_MAXTICK_REBUILDS = 3

// Same semantics as offchain-transactions.ts's private copy (kept local to
// avoid a circular import; both must stay in sync).
function isLocalhostEndpoint(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url.trim())
}

const MAXTICK_MSG_RE = /greater than max tick/i
const REPORTED_MAX_RE = /max tick:\s*(\d+)/i

export interface MaxTickRetryOptions<T> {
  rpc: Pick<QKeepRpcClient, 'broadcastTransaction' | 'getTickSnapshot'>
  settings: Pick<QKeepNetworkSettings, 'primaryRpcUrl' | 'tickOffset'>
  initialTargetTick: number
  initialEpoch: number
  /** Skip retries entirely when the caller pinned an explicit tick (MINOR-3). */
  skipRetry?: boolean
  /** Sign a fresh tx at `tick` (seed session is cached after the first call). */
  signAt: (tick: number) => Promise<T>
}

export interface MaxTickRetryResult<T> {
  signed: T
  receipt: Awaited<ReturnType<QKeepRpcClient['broadcastTransaction']>>
  /** The tick of the ACCEPTED tx (record this, not the initial one). */
  finalTargetTick: number
  /** Epoch at acceptance time (tracks rollover across retries — NIT-1). */
  finalEpoch: number
  /** Rebuilds performed (0 = first broadcast succeeded). */
  rebuilds: number
}

export async function broadcastWithMaxTickRetry<T extends { signedTx: Uint8Array }>(
  opts: MaxTickRetryOptions<T>,
): Promise<MaxTickRetryResult<T>> {
  let currentTargetTick = opts.initialTargetTick
  let currentEpoch = opts.initialEpoch
  let signed = await opts.signAt(currentTargetTick)
  let rebuilds = 0

  for (let attempt = 0; ; attempt++) {
    try {
      const receipt = await opts.rpc.broadcastTransaction(signed.signedTx)
      return { signed, receipt, finalTargetTick: currentTargetTick, finalEpoch: currentEpoch, rebuilds }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const exhausted = opts.skipRetry === true || attempt >= MAX_MAXTICK_REBUILDS
      if (!MAXTICK_MSG_RE.test(msg) || exhausted) throw e

      // MAJOR-1: anchor monotonically above BOTH the node's reported max tick
      // and any tick-info we've seen, so lagging replicas / tickOffset >=
      // maxOffset can never re-broadcast the same stale tick.
      rebuilds++
      const snap = await opts.rpc.getTickSnapshot()
      const reported = REPORTED_MAX_RE.exec(msg)
      const reportedMaxTick =
        reported && Number.isFinite(Number(reported[1])) ? Number(reported[1]) : 0
      const floorTick = Math.max(snap.tick, reportedMaxTick, currentTargetTick)
      const maxOffset = isLocalhostEndpoint(opts.settings.primaryRpcUrl) ? 25 : 60
      const baseOffset = Math.max(2, Math.min(maxOffset, opts.settings.tickOffset || 10))
      currentTargetTick = floorTick + Math.min(maxOffset, baseOffset + 10 * rebuilds)
      // NIT-1: an epoch rollover can happen between attempts — track it.
      if (snap.epoch > 0) currentEpoch = snap.epoch
      signed = await opts.signAt(currentTargetTick)
    }
  }
}