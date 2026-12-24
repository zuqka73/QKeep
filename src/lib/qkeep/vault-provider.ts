import { addressToPublicKey32 } from '../crypto/qubic-keys'
import { bytesToHex, hexToBytes } from '../encoding'
import { extensionStorage, type KeyValueStorage } from '../keystore/storage'
import {
  QKeepRpcClient,
  resolveVaultMode,
  type ProcessedTickInterval,
  type QKeepNetworkSettings,
  type QKeepVaultMode,
} from '../rpc/client'
import { type DecodedProtocolStats } from './codec'
import { tryDecodeOffchainAnchor, verifyArchivedTxSignature } from './offchain-anchor'
import { reconcileOffchainVaultState, resolveEpochForTick } from './offchain-state'
import {
  type ArchivedTransactionRecord,
  type CachedTickIntervalsRecordV1,
  OFFCHAIN_CACHE_KEY_PREFIX,
  OFFCHAIN_INTERVALS_KEY_PREFIX,
  OFFCHAIN_PENDING_TXS_KEY_PREFIX,
  type OffchainObservationCacheV1,
  type PendingOffchainProtocolTx,
  QKEEP_OFFCHAIN_INPUT_TYPE,
  type SerializedVerifiedOffchainEvent,
  type VaultView,
  type VerifiedOffchainEvent,
} from './offchain-types'

const MAX_CACHED_CONFIRMED_EVENTS = 512
const ARCHIVE_MAX_OFFSET_PLUS_SIZE = 10_000
const ARCHIVE_PAGE_SIZE = 100

export interface VaultViewSnapshot {
  vault: VaultView
  protocolStats: DecodedProtocolStats | null
  walletBalanceQu: bigint
  currentEpoch: number
  currentTick: number
  currentEpochInitialTick?: number
  endpointUsed: string
  /** Processed tick intervals for the last epochs (intra-epoch time estimates). */
  intervals?: readonly ProcessedTickInterval[]
}

export interface FetchVaultViewOptions {
  /** Bypass incremental tx cache and perform a full cold-start scan from tick 0. */
  forceFullRescan?: boolean
}

export interface VaultViewProvider {
  readonly mode: QKeepVaultMode
  getVaultView(
    principalIdentity: string,
    options?: FetchVaultViewOptions,
  ): Promise<VaultViewSnapshot>
}

function originKeyFromSettings(settings: QKeepNetworkSettings): string {
  const raw = (settings.queryApiBaseUrl || settings.primaryRpcUrl).trim().replace(/\/+$/, '')
  try {
    return new URL(raw).host.replace(/[^a-zA-Z0-9._-]/g, '_')
  } catch {
    return raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'default'
  }
}

export async function loadPendingOffchainTxs(
  identity: string,
  storage: KeyValueStorage = extensionStorage,
): Promise<PendingOffchainProtocolTx[]> {
  const key = `${OFFCHAIN_PENDING_TXS_KEY_PREFIX}${identity.trim()}`
  const saved = await storage.get<PendingOffchainProtocolTx[]>(key)
  return Array.isArray(saved) ? saved : []
}

export async function savePendingOffchainTxs(
  identity: string,
  pending: PendingOffchainProtocolTx[],
  storage: KeyValueStorage = extensionStorage,
): Promise<void> {
  const key = `${OFFCHAIN_PENDING_TXS_KEY_PREFIX}${identity.trim()}`
  if (pending.length === 0) {
    await storage.remove(key)
    return
  }
  await storage.set(key, pending)
}

export async function recordPendingOffchainTx(
  pendingTx: PendingOffchainProtocolTx,
  storage: KeyValueStorage = extensionStorage,
): Promise<void> {
  const existing = await loadPendingOffchainTxs(pendingTx.sourceIdentity, storage)
  const filtered = existing.filter(
    (item) => item.txId.toLowerCase() !== pendingTx.txId.toLowerCase(),
  )
  filtered.push(pendingTx)
  await savePendingOffchainTxs(pendingTx.sourceIdentity, filtered, storage)
}

export async function clearOffchainObservationCache(
  identity: string,
  storage: KeyValueStorage = extensionStorage,
): Promise<void> {
  await storage.remove(`${OFFCHAIN_CACHE_KEY_PREFIX}${identity.trim()}`)
}

async function loadOrRefreshTickIntervals(
  rpc: QKeepRpcClient,
  settings: QKeepNetworkSettings,
  currentEpoch: number,
  storage: KeyValueStorage,
): Promise<ProcessedTickInterval[]> {
  const originKey = originKeyFromSettings(settings)
  const cacheKey = `${OFFCHAIN_INTERVALS_KEY_PREFIX}${originKey}`
  const cached = await storage.get<CachedTickIntervalsRecordV1>(cacheKey)

  if (
    cached &&
    cached.schemaVersion === 1 &&
    Array.isArray(cached.intervals) &&
    cached.intervals.length > 0 &&
    currentEpoch > 0 &&
    cached.highestEpoch >= currentEpoch
  ) {
    return cached.intervals
  }

  try {
    const fresh = await rpc.getProcessedTickIntervals()
    if (fresh.length > 0) {
      const highestEpoch = fresh.reduce((m, s) => Math.max(m, s.epoch), 0)
      await storage.set<CachedTickIntervalsRecordV1>(cacheKey, {
        schemaVersion: 1,
        rpcOrigin: originKey,
        highestEpoch,
        intervals: fresh,
        fetchedAt: new Date().toISOString(),
      })
      return fresh
    }
  } catch {
    // Fall back to cached intervals if temporary network hiccup
  }

  return cached?.intervals ?? []
}

function serializeEvent(ev: VerifiedOffchainEvent, rawBytes: Uint8Array): SerializedVerifiedOffchainEvent {
  return {
    txId: ev.txId,
    sourceIdentity: ev.sourceIdentity,
    destinationIdentity: ev.destinationIdentity,
    amountQuString: ev.amountQu.toString(),
    tickNumber: ev.tickNumber,
    epoch: ev.epoch,
    moneyFlew: ev.moneyFlew,
    signatureVerified: ev.signatureVerified,
    inputBytesHex: bytesToHex(rawBytes, false),
  }
}

function deserializeCachedEvents(
  items: readonly SerializedVerifiedOffchainEvent[],
): Array<{ event: VerifiedOffchainEvent; rawBytes: Uint8Array }> {
  const out: Array<{ event: VerifiedOffchainEvent; rawBytes: Uint8Array }> = []
  for (const item of items) {
    try {
      const rawBytes = hexToBytes(item.inputBytesHex)
      const anchor = tryDecodeOffchainAnchor(rawBytes)
      if (!anchor) continue
      out.push({
        rawBytes,
        event: {
          txId: item.txId,
          sourceIdentity: item.sourceIdentity,
          destinationIdentity: item.destinationIdentity,
          amountQu: BigInt(item.amountQuString || '0'),
          tickNumber: item.tickNumber,
          epoch: item.epoch,
          moneyFlew: item.moneyFlew,
          signatureVerified: item.signatureVerified,
          isOptimisticPending: false,
          anchor,
        },
      })
    } catch {
      // Drop corrupted cached entry
    }
  }
  return out
}

export class ContractVaultViewProvider implements VaultViewProvider {
  readonly mode = 'contract' as const

  constructor(
    private readonly rpc: QKeepRpcClient,
    private readonly settings: QKeepNetworkSettings,
  ) {}

  async getVaultView(principalIdentity: string): Promise<VaultViewSnapshot> {
    const cleanId = principalIdentity.trim()
    const [tickSnap, decodedVault, balRes, statsRes] = await Promise.all([
      this.rpc.getTickSnapshot(),
      this.rpc.getVault(cleanId),
      this.rpc.getBalance(cleanId).catch(() => null),
      this.rpc.getProtocolStats().catch(() => null),
    ])

    let currentEpoch = tickSnap.epoch
    if (currentEpoch === 0 && statsRes && statsRes.currentEpoch > 0) {
      currentEpoch = statsRes.currentEpoch
    }

    const vault: VaultView = {
      ...decodedVault,
      mode: 'contract',
      provenance: {
        mode: 'contract',
        contractIndex: this.settings.contractIndex,
      },
    }

    return {
      vault,
      protocolStats: statsRes,
      walletBalanceQu: balRes ? balRes.balanceQu : decodedVault.balanceQu,
      currentEpoch,
      currentTick: tickSnap.tick,
      ...(tickSnap.initialTick ? { currentEpochInitialTick: tickSnap.initialTick } : {}),
      endpointUsed: tickSnap.endpointUsed,
    }
  }
}

export class OffchainVaultViewProvider implements VaultViewProvider {
  readonly mode = 'offchain' as const
  private readonly storage: KeyValueStorage

  constructor(
    private readonly rpc: QKeepRpcClient,
    private readonly settings: QKeepNetworkSettings,
    storage: KeyValueStorage = extensionStorage,
  ) {
    this.storage = storage
  }

  private async fetchPaginatedProtocolTxs(
    identity: string,
    minTick?: number,
  ): Promise<{ records: ArchivedTransactionRecord[]; validForTick: number }> {
    const records: ArchivedTransactionRecord[] = []
    let validForTick = 0
    let offset = 0

    while (offset + ARCHIVE_PAGE_SIZE <= ARCHIVE_MAX_OFFSET_PLUS_SIZE) {
      const page = await this.rpc.getTransactionsForIdentity({
        identity,
        sourceFilter: identity,
        inputTypeFilter: QKEEP_OFFCHAIN_INPUT_TYPE,
        ...(minTick !== undefined && minTick > 0 ? { minTick } : {}),
        offset,
        size: ARCHIVE_PAGE_SIZE,
      })
      if (page.validForTick > validForTick) {
        validForTick = page.validForTick
      }
      records.push(...page.transactions)

      offset += page.rawReturnedCount
      if (
        page.rawReturnedCount < ARCHIVE_PAGE_SIZE ||
        offset >= page.totalHits ||
        page.rawReturnedCount === 0
      ) {
        break
      }
    }

    return { records, validForTick }
  }

  private async verifyAndConvertRecord(
    tx: ArchivedTransactionRecord,
    identity: string,
    intervals: readonly ProcessedTickInterval[],
    liveEpoch: number,
    liveEpochInitialTick?: number,
  ): Promise<{ event: VerifiedOffchainEvent; rawBytes: Uint8Array } | null> {
    if (tx.source !== identity || tx.inputType !== QKEEP_OFFCHAIN_INPUT_TYPE) {
      return null
    }
    const sigOk = verifyArchivedTxSignature(tx)
    // Missing signature = unverifiable, NOT verified: only a localhost devnet node may omit it.
    const allowUnsigned = /\/\/(127\.0\.0\.1|localhost)([:/]|$)/.test(
      this.settings.primaryRpcUrl || '',
    )
    if (sigOk === false || (sigOk === null && !allowUnsigned)) {
      return null
    }
    const anchor = tryDecodeOffchainAnchor(tx.inputBytes)
    if (!anchor) {
      return null
    }

    let txEpoch = resolveEpochForTick(
      tx.tickNumber,
      intervals,
      liveEpoch,
      liveEpochInitialTick,
    )
    if (!txEpoch || txEpoch <= 0) {
      txEpoch = await this.rpc.getTickEpoch(tx.tickNumber).catch(() => 0)
    }
    if (!txEpoch || txEpoch <= 0) {
      txEpoch = anchor.anchorEpochHint > 0 ? anchor.anchorEpochHint : liveEpoch
    }
    if (txEpoch <= 0) {
      return null
    }

    return {
      rawBytes: tx.inputBytes,
      event: {
        txId: tx.hash,
        sourceIdentity: tx.source,
        destinationIdentity: tx.destination,
        amountQu: tx.amountQu,
        tickNumber: tx.tickNumber,
        epoch: txEpoch,
        moneyFlew: tx.moneyFlew,
        signatureVerified: sigOk === true,
        isOptimisticPending: false,
        anchor,
      },
    }
  }

  async getVaultView(
    principalIdentity: string,
    options?: FetchVaultViewOptions,
  ): Promise<VaultViewSnapshot> {
    const cleanId = principalIdentity.trim()
    const principalPk32 = addressToPublicKey32(cleanId)
    const originKey = originKeyFromSettings(this.settings)
    const cacheKey = `${OFFCHAIN_CACHE_KEY_PREFIX}${cleanId}`

    const [tickSnap, balSnap, lastProcRes] = await Promise.all([
      this.rpc.getTickSnapshot(),
      this.rpc.getBalance(cleanId),
      this.rpc.getLastProcessedTick().catch(() => null),
    ])

    const currentEpoch = tickSnap.epoch || lastProcRes?.epoch || 0
    const currentTick = tickSnap.tick
    const currentEpochInitialTick =
      tickSnap.initialTick ||
      (lastProcRes?.epoch === currentEpoch ? lastProcRes.intervalInitialTick : undefined)

    const intervals = await loadOrRefreshTickIntervals(
      this.rpc,
      this.settings,
      currentEpoch,
      this.storage,
    )

    const rawCache = await this.storage.get<OffchainObservationCacheV1>(cacheKey)
    const archiverTickBeforeFetch = lastProcRes?.tickNumber ?? currentTick

    // Detect chain reset (devnet restart where tick went backward or epoch initialTick shifted)
    const isChainReset = Boolean(
      rawCache &&
        ((archiverTickBeforeFetch > 0 && archiverTickBeforeFetch < rawCache.watermarkTick) ||
          (currentEpoch === rawCache.watermarkEpoch &&
            currentEpochInitialTick &&
            rawCache.watermarkEpochInitialTick > 0 &&
            currentEpochInitialTick !== rawCache.watermarkEpochInitialTick)),
    )

    const useIncremental = Boolean(
      !options?.forceFullRescan &&
        !isChainReset &&
        rawCache &&
        rawCache.schemaVersion === 1 &&
        rawCache.rpcOrigin === originKey &&
        rawCache.identity === cleanId,
    )

    if (isChainReset) {
      await savePendingOffchainTxs(cleanId, [], this.storage)
    }

    const confirmedMap = new Map<
      string,
      { event: VerifiedOffchainEvent; rawBytes: Uint8Array }
    >()

    if (useIncremental && rawCache) {
      for (const item of deserializeCachedEvents(rawCache.confirmedEvents)) {
        confirmedMap.set(item.event.txId.toLowerCase(), item)
      }
    }

    let archiveQueryFailed = false
    let queriedValidForTick = 0
    try {
      const minTick =
        useIncremental && rawCache ? Math.max(1, rawCache.watermarkTick - 5) : undefined
      const fetched = await this.fetchPaginatedProtocolTxs(cleanId, minTick)
      queriedValidForTick = fetched.validForTick

      for (const rec of fetched.records) {
        const converted = await this.verifyAndConvertRecord(
          rec,
          cleanId,
          intervals,
          currentEpoch,
          currentEpochInitialTick,
        )
        if (converted) {
          confirmedMap.set(converted.event.txId.toLowerCase(), converted)
        }
      }
    } catch (err) {
      // If we have a valid cache, degrade gracefully with 'archive-lagging' rather than crashing badge
      if (!useIncremental || !rawCache) {
        throw err
      }
      archiveQueryFailed = true
    }

    const archiverProcessedTick = archiveQueryFailed
      ? (rawCache?.watermarkTick ?? 0)
      : Math.max(lastProcRes?.tickNumber ?? 0, queriedValidForTick) || currentTick

    // Reconcile optimistic pending txs (also probing getTransactionByHash before dropping on Bob)
    const pendingList = await loadPendingOffchainTxs(cleanId, this.storage)
    const survivingPending: PendingOffchainProtocolTx[] = []
    const optimisticEvents: VerifiedOffchainEvent[] = []
    const droppedPendingTxIds: string[] = useIncremental
      ? [...(rawCache?.droppedPendingTxIds ?? [])]
      : []

    for (const p of pendingList) {
      const key = p.txId.trim().toLowerCase()
      if (confirmedMap.has(key)) {
        // Confirmed in archive — remove from pending queue
        continue
      }

      if (!archiveQueryFailed && archiverProcessedTick > p.targetTick) {
        // Probe getTransactionByHash once before declaring dropped (covers Bob 0-QU transfers)
        const directTx = await this.rpc.getTransactionByHash(p.txId).catch(() => null)
        if (directTx) {
          const converted = await this.verifyAndConvertRecord(
            directTx,
            cleanId,
            intervals,
            currentEpoch,
            currentEpochInitialTick,
          )
          if (converted) {
            confirmedMap.set(key, converted)
            continue
          }
        }
        if (!droppedPendingTxIds.includes(p.txId)) {
          droppedPendingTxIds.push(p.txId)
        }
        continue
      }

      survivingPending.push(p)
      try {
        const rawBytes = hexToBytes(p.inputBytesHex)
        const anchor = tryDecodeOffchainAnchor(rawBytes)
        if (anchor) {
          optimisticEvents.push({
            txId: p.txId,
            sourceIdentity: p.sourceIdentity,
            destinationIdentity: p.destinationIdentity,
            amountQu: BigInt(p.amountQuString || '0'),
            tickNumber: p.targetTick,
            epoch: p.signedAtEpoch || currentEpoch,
            moneyFlew: null,
            // Locally-signed overlay: this pending tx was signed by the user's own
            // keystore seconds ago. The reconciler skips signatureVerified === false
            // events (archive-forgery filter), so the optimistic overlay must stay true.
            signatureVerified: true,
            isOptimisticPending: true,
            anchor,
          })
        }
      } catch {
        // Ignore malformed pending entry
      }
    }

    await savePendingOffchainTxs(cleanId, survivingPending, this.storage)

    const confirmedEntries = Array.from(confirmedMap.values()).sort(
      (a, b) => a.event.tickNumber - b.event.tickNumber,
    )
    const trimmedEntries = confirmedEntries.slice(-MAX_CACHED_CONFIRMED_EVENTS)

    if (!archiveQueryFailed) {
      await this.storage.set<OffchainObservationCacheV1>(cacheKey, {
        schemaVersion: 1,
        rpcOrigin: originKey,
        identity: cleanId,
        watermarkTick: archiverProcessedTick,
        watermarkEpoch: currentEpoch,
        watermarkEpochInitialTick: currentEpochInitialTick ?? 0,
        confirmedEvents: trimmedEntries.map((e) => serializeEvent(e.event, e.rawBytes)),
        droppedPendingTxIds: droppedPendingTxIds.slice(-10),
        updatedAt: new Date().toISOString(),
      })
    }

    const allEvents: VerifiedOffchainEvent[] = [
      ...trimmedEntries.map((e) => e.event),
      ...optimisticEvents,
    ]

    const vault = reconcileOffchainVaultState({
      principalIdentity: cleanId,
      principalPublicKey32: principalPk32,
      events: allEvents,
      currentEpoch,
      currentTick,
      currentEpochInitialTick,
      liveBalanceQu: balSnap.balanceQu,
      archiverProcessedTick: archiveQueryFailed ? 0 : archiverProcessedTick,
      intervals,
      droppedPendingTxIds: droppedPendingTxIds.slice(-10),
    })

    if (archiveQueryFailed && vault.found && vault.provenance.mode === 'offchain') {
      vault.provenance.anchorStatus = 'archive-lagging'
    }

    return {
      vault,
      protocolStats: null,
      walletBalanceQu: balSnap.balanceQu,
      currentEpoch,
      currentTick,
      ...(currentEpochInitialTick ? { currentEpochInitialTick } : {}),
      endpointUsed: tickSnap.endpointUsed,
      intervals,
    }
  }
}

export function createVaultViewProvider(
  rpc: QKeepRpcClient,
  settings: QKeepNetworkSettings,
  storage: KeyValueStorage = extensionStorage,
): VaultViewProvider {
  return resolveVaultMode(settings) === 'offchain'
    ? new OffchainVaultViewProvider(rpc, settings, storage)
    : new ContractVaultViewProvider(rpc, settings)
}
