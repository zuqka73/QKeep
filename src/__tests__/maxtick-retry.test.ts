/**
 * QKeep v0.1.5 — max-tick broadcast retry (audit MAJOR-1/MAJOR-2 coverage).
 *
 * The helper is dependency-injected (rpc + signAt), so the whole retry state
 * machine is unit-testable without seed fixtures or a live RPC:
 *  - success on first broadcast (no rebuild)
 *  - rebuild-and-succeed after the node's "greater than max tick" 400
 *  - MAJOR-1 monotonic floor: reported max tick + lagging tick-info +
 *    tickOffset == maxOffset can never re-broadcast a stale/equal tick
 *  - non-matching errors rethrow immediately (no wasted rebuilds)
 *  - exhaustion after exactly MAX_MAXTICK_REBUILDS rebuilds
 *  - skipRetry honors pinned explicit ticks (MINOR-3)
 *  - snapshot failure during retry propagates
 *  - epoch rollover tracking (NIT-1)
 */
import { describe, expect, it, vi } from 'vitest'
import { broadcastWithMaxTickRetry, MAX_MAXTICK_REBUILDS } from '../lib/qkeep/maxtick-retry'
import type { QKeepNetworkSettings, QKeepRpcClient } from '../lib/rpc/client'

/** The exact node error shape observed on mainnet Dec 26 2026 (wrapped by the client). */
function nodeMaxTickErr(target: number, max: number): Error {
  return new Error(
    `Broadcast failed across all RPC endpoints (https://rpc.qubic.org: REST broadcast HTTP 400: ` +
      `{"code":3,"message":"Target tick: ${target} for the transaction should be greater than max tick: ${max}","details":[]}` +
      ` | https://api.qubic.org: Failed to fetch)`,
  )
}

interface FakeSigned {
  signedTx: Uint8Array
  txId: string
}

function fakeSignAt() {
  return vi.fn(async (tick: number): Promise<FakeSigned> => ({
    signedTx: new Uint8Array([tick % 251, (tick >> 8) % 251, 7, 9]),
    txId: `tx-${tick}`,
  }))
}

function fakeRpc(opts: {
  broadcast?: (call: number, bytes: Uint8Array) => Promise<unknown> | unknown
  snapshot?: () => { tick: number; epoch: number } | Promise<{ tick: number; epoch: number }>
}) {
  const broadcastTransaction = vi.fn(async (bytes: Uint8Array) => {
    const call = broadcastTransaction.mock.calls.length
    if (opts.broadcast) return opts.broadcast(call, bytes)
    return { txId: 'accepted', endpointUsed: 'https://rpc.qubic.org', rawResponse: {} }
  })
  const getTickSnapshot = vi.fn(async () => opts.snapshot?.() ?? { tick: 105, epoch: 245 })
  return {
    rpc: {
      broadcastTransaction,
      getTickSnapshot,
    } as unknown as Pick<QKeepRpcClient, 'broadcastTransaction' | 'getTickSnapshot'>,
    broadcastTransaction,
    getTickSnapshot,
  }
}

const SETTINGS: Pick<QKeepNetworkSettings, 'primaryRpcUrl' | 'tickOffset'> = {
  primaryRpcUrl: 'https://rpc.qubic.org',
  tickOffset: 10,
}

describe('broadcastWithMaxTickRetry', () => {
  it('succeeds on the first broadcast: no rebuild, initial tick recorded', async () => {
    const { rpc, broadcastTransaction } = fakeRpc({})
    const signAt = fakeSignAt()
    const result = await broadcastWithMaxTickRetry<FakeSigned>({
      rpc,
      settings: SETTINGS,
      initialTargetTick: 100,
      initialEpoch: 245,
      signAt,
    })
    expect(broadcastTransaction).toHaveBeenCalledTimes(1)
    expect(signAt).toHaveBeenCalledTimes(1)
    expect(signAt).toHaveBeenCalledWith(100)
    expect(result.finalTargetTick).toBe(100)
    expect(result.finalEpoch).toBe(245)
    expect(result.rebuilds).toBe(0)
    expect(result.receipt).toMatchObject({ txId: 'accepted' })
  })

  it('rebuilds with a fresh tick above the node-reported max and succeeds (the real-world case)', async () => {
    // Mainnet Dec 26: target 94661019 == max tick 94661019 → rejected once.
    const { rpc, broadcastTransaction, getTickSnapshot } = fakeRpc({
      broadcast: (call) => {
        if (call === 1) throw nodeMaxTickErr(94_661_019, 94_661_019)
        return { txId: 'accepted-retry', endpointUsed: 'x', rawResponse: {} }
      },
      snapshot: () => ({ tick: 94_661_021, epoch: 245 }),
    })
    const signAt = fakeSignAt()
    const result = await broadcastWithMaxTickRetry<FakeSigned>({
      rpc,
      settings: SETTINGS,
      initialTargetTick: 94_661_019,
      initialEpoch: 245,
      signAt,
    })
    expect(broadcastTransaction).toHaveBeenCalledTimes(2)
    expect(getTickSnapshot).toHaveBeenCalledTimes(1)
    expect(signAt).toHaveBeenCalledTimes(2)
    // MAJOR-1 floor: max(snap 94661021, reportedMax 94661019, current 94661019)
    // + buffer min(60, 10 + 10*1) = +20 → 94661041. Strictly above reported max.
    const rebuiltTick = signAt.mock.calls[1]![0] as number
    expect(rebuiltTick).toBe(94_661_041)
    expect(rebuiltTick).toBeGreaterThan(94_661_019)
    expect(result.finalTargetTick).toBe(rebuiltTick)
    expect(result.rebuilds).toBe(1)
    expect(result.receipt).toMatchObject({ txId: 'accepted-retry' })
  })

  it('MAJOR-1: monotonic floor when tickOffset == maxOffset and tick-info never advances', async () => {
    // settings.tickOffset = 60 == mainnet maxOffset; snapshot stuck at 105.
    // Without the floor (max of snap/reported/current), every rebuild would
    // re-sign the SAME stale tick. With it, the tick must strictly advance.
    const { rpc } = fakeRpc({
      broadcast: (call) => {
        if (call <= MAX_MAXTICK_REBUILDS) throw nodeMaxTickErr(100 + call, 100 + call)
        return { txId: 'accepted', endpointUsed: 'x', rawResponse: {} }
      },
      snapshot: () => ({ tick: 105, epoch: 245 }),
    })
    const signAt = fakeSignAt()
    const result = await broadcastWithMaxTickRetry<FakeSigned>({
      rpc,
      settings: { ...SETTINGS, tickOffset: 60 },
      initialTargetTick: 100,
      initialEpoch: 245,
      signAt,
    })
    const ticks = signAt.mock.calls.map((c) => c[0] as number)
    expect(ticks.length).toBe(MAX_MAXTICK_REBUILDS + 1)
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i]!).toBeGreaterThan(ticks[i - 1]!)
    }
    expect(result.finalTargetTick).toBe(ticks[ticks.length - 1])
    expect(result.rebuilds).toBe(MAX_MAXTICK_REBUILDS)
  })

  it('MAJOR-1: lagging tick-info replica still anchors above the node-reported max', async () => {
    // snapshot reports a tick BEHIND the node's max (load-balanced replica lag)
    const { rpc } = fakeRpc({
      broadcast: (call) => {
        if (call === 1) throw nodeMaxTickErr(500, 900)
        return { txId: 'accepted', endpointUsed: 'x', rawResponse: {} }
      },
      snapshot: () => ({ tick: 480, epoch: 245 }),
    })
    const signAt = fakeSignAt()
    await broadcastWithMaxTickRetry<FakeSigned>({
      rpc,
      settings: SETTINGS,
      initialTargetTick: 500,
      initialEpoch: 245,
      signAt,
    })
    const rebuiltTick = signAt.mock.calls[1]![0] as number
    // floor = max(480, 900, 500) = 900 → rebuilt above the REPORTED max, not the lagging snapshot
    expect(rebuiltTick).toBeGreaterThan(900)
  })

  it('non-matching errors rethrow immediately — no snapshot, no rebuild', async () => {
    const { rpc, broadcastTransaction, getTickSnapshot } = fakeRpc({
      broadcast: () => {
        throw new Error('Broadcast failed: HTTP 500 internal')
      },
    })
    const signAt = fakeSignAt()
    await expect(
      broadcastWithMaxTickRetry<FakeSigned>({
        rpc,
        settings: SETTINGS,
        initialTargetTick: 100,
        initialEpoch: 245,
        signAt,
      }),
    ).rejects.toThrow('HTTP 500')
    expect(broadcastTransaction).toHaveBeenCalledTimes(1)
    expect(getTickSnapshot).not.toHaveBeenCalled()
    expect(signAt).toHaveBeenCalledTimes(1)
  })

  it('exhausts after exactly MAX_MAXTICK_REBUILDS rebuilds and throws the last error', async () => {
    let calls = 0
    const { rpc, broadcastTransaction } = fakeRpc({
      broadcast: () => {
        calls++
        throw nodeMaxTickErr(100 + calls, 100 + calls)
      },
    })
    const signAt = fakeSignAt()
    await expect(
      broadcastWithMaxTickRetry<FakeSigned>({
        rpc,
        settings: SETTINGS,
        initialTargetTick: 100,
        initialEpoch: 245,
        signAt,
      }),
    ).rejects.toThrow(/greater than max tick/i)
    expect(broadcastTransaction).toHaveBeenCalledTimes(MAX_MAXTICK_REBUILDS + 1)
    expect(signAt).toHaveBeenCalledTimes(MAX_MAXTICK_REBUILDS + 1)
  })

  it('skipRetry: pinned explicit tick rethrows without rebuilding (MINOR-3)', async () => {
    const { rpc, broadcastTransaction } = fakeRpc({
      broadcast: () => {
        throw nodeMaxTickErr(100, 100)
      },
    })
    const signAt = fakeSignAt()
    await expect(
      broadcastWithMaxTickRetry<FakeSigned>({
        rpc,
        settings: SETTINGS,
        initialTargetTick: 100,
        initialEpoch: 245,
        skipRetry: true,
        signAt,
      }),
    ).rejects.toThrow(/greater than max tick/i)
    expect(broadcastTransaction).toHaveBeenCalledTimes(1)
    expect(signAt).toHaveBeenCalledTimes(1)
  })

  it('snapshot failure during retry propagates without further broadcasts', async () => {
    const { rpc, broadcastTransaction } = fakeRpc({
      broadcast: () => {
        throw nodeMaxTickErr(100, 100)
      },
    })
    ;(rpc.getTickSnapshot as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error('tick-info endpoint down')
    })
    const signAt = fakeSignAt()
    await expect(
      broadcastWithMaxTickRetry<FakeSigned>({
        rpc,
        settings: SETTINGS,
        initialTargetTick: 100,
        initialEpoch: 245,
        signAt,
      }),
    ).rejects.toThrow('tick-info endpoint down')
    expect(broadcastTransaction).toHaveBeenCalledTimes(1)
    expect(signAt).toHaveBeenCalledTimes(1)
  })

  it('tracks epoch rollover across a retry (NIT-1)', async () => {
    const { rpc } = fakeRpc({
      broadcast: (call) => {
        if (call === 1) throw nodeMaxTickErr(100, 100)
        return { txId: 'accepted', endpointUsed: 'x', rawResponse: {} }
      },
      snapshot: () => ({ tick: 105, epoch: 246 }), // rolled over mid-retry
    })
    const signAt = fakeSignAt()
    const result = await broadcastWithMaxTickRetry<FakeSigned>({
      rpc,
      settings: SETTINGS,
      initialTargetTick: 100,
      initialEpoch: 245,
      signAt,
    })
    expect(result.finalEpoch).toBe(246)
  })
})