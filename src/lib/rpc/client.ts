import { addressToPublicKey32, transactionIdFromBytes } from './rpc-helpers'
import { SHOW_SC_CUSTODY_MODE } from '../qkeep/constants'
import { base64ToBytes, bytesToBase64, bytesToHex, hexToBytes } from '../encoding'
import { extensionStorage, type KeyValueStorage } from '../keystore/storage'
import {
  decodeGetHeirCommitmentOutput,
  decodeGetProtocolStatsOutput,
  decodeGetVaultContactBlobsOutput,
  decodeGetVaultOutput,
  encodeGetProtocolStatsInput,
  encodePrincipalQueryInput,
  SIZEOF_GET_HEIR_COMMITMENT_OUTPUT,
  type DecodedHeirCommitment,
  type DecodedProtocolStats,
  type DecodedVaultContactBlobs,
  type DecodedVaultView,
} from '../qkeep/codec'
import { DEFAULT_QKEEP_CONTRACT_INDEX, QKeepFunctionId } from '../qkeep/constants'
import { decodeRpcInputData, decodeRpcSignature64 } from '../qkeep/offchain-anchor'
import {
  type ArchivedTransactionRecord,
  type ProcessedTickInterval,
  type QKeepVaultMode,
} from '../qkeep/offchain-types'

export type { ArchivedTransactionRecord, ProcessedTickInterval, QKeepVaultMode }

export const NETWORK_SETTINGS_STORAGE_KEY = 'qkeep.network.settings.v1'

export type NetworkPresetId = 'local-testnet' | 'mainnet-offchain' | 'mainnet' | 'custom'

export interface QKeepNetworkSettings {
  preset: NetworkPresetId
  vaultMode?: QKeepVaultMode
  networkLabel: string
  primaryRpcUrl: string
  fallbackRpcUrls: string[]
  queryApiBaseUrl?: string
  contractIndex: number
  tickOffset: number
  relayerKeyEpoch: number
  primaryRelayerPubKeyHex: string
  backupRelayerPubKeyHex: string
  relayerHealthUrl: string
}

export interface ChainTickSnapshot {
  tick: number
  epoch: number
  initialTick?: number
  endpointUsed: string
}

export interface AccountBalanceSnapshot {
  identity: string
  balanceQu: bigint
  incomingAmountQu: bigint
  outgoingAmountQu: bigint
  tick: number
  latestIncomingTransferTick?: number
  latestOutgoingTransferTick?: number
  numberOfIncomingTransfers?: number
  numberOfOutgoingTransfers?: number
  endpointUsed: string
}

export interface BroadcastReceipt {
  txId: string
  endpointUsed: string
  rawResponse: unknown
}

export interface ArchiverLastProcessedTick {
  tickNumber: number
  epoch: number
  intervalInitialTick: number
  endpointUsed: string
}

export interface GetIdentityTransactionsParams {
  identity: string
  sourceFilter?: string
  destinationFilter?: string
  inputTypeFilter?: number
  minTick?: number
  maxTick?: number
  offset?: number
  size?: number
}

export interface IdentityTransactionsPage {
  validForTick: number
  totalHits: number
  from: number
  size: number
  rawReturnedCount: number
  transactions: ArchivedTransactionRecord[]
  endpointUsed: string
}

export const LOCAL_TESTNET_PRESET: QKeepNetworkSettings = {
  preset: 'local-testnet',
  vaultMode: 'contract',
  networkLabel: 'Local Testnet (:50420 / SC #30)',
  primaryRpcUrl: 'http://127.0.0.1:50420/qubic',
  fallbackRpcUrls: ['http://127.0.0.1:41841', 'http://127.0.0.1:40420/qubic'],
  contractIndex: DEFAULT_QKEEP_CONTRACT_INDEX,
  tickOffset: 5,
  relayerKeyEpoch: 1,
  primaryRelayerPubKeyHex: '',
  backupRelayerPubKeyHex: '',
  relayerHealthUrl: '',
}

export const MAINNET_OFFCHAIN_PRESET: QKeepNetworkSettings = {
  preset: 'mainnet-offchain',
  vaultMode: 'offchain',
  networkLabel: 'Qubic Mainnet',
  primaryRpcUrl: 'https://rpc.qubic.org',
  fallbackRpcUrls: ['https://api.qubic.org'],
  queryApiBaseUrl: 'https://rpc.qubic.org',
  contractIndex: 0,
  tickOffset: 10,
  relayerKeyEpoch: 1,
  primaryRelayerPubKeyHex: '',
  backupRelayerPubKeyHex: '',
  relayerHealthUrl: '',
}

export const MAINNET_PRESET: QKeepNetworkSettings = {
  preset: 'mainnet',
  vaultMode: 'contract',
  networkLabel: 'Qubic Mainnet',
  primaryRpcUrl: 'https://rpc.qubic.org/qubic',
  fallbackRpcUrls: ['https://rpc.qubic.org'],
  contractIndex: DEFAULT_QKEEP_CONTRACT_INDEX,
  tickOffset: 7,
  relayerKeyEpoch: 1,
  primaryRelayerPubKeyHex: '',
  backupRelayerPubKeyHex: '',
  relayerHealthUrl: '',
}

export function resolveVaultMode(settings: QKeepNetworkSettings): QKeepVaultMode {
  if (settings.vaultMode === 'offchain' || settings.vaultMode === 'contract') {
    return settings.vaultMode
  }
  return settings.preset === 'mainnet-offchain' ? 'offchain' : 'contract'
}

export async function loadNetworkSettings(
  storage: KeyValueStorage = extensionStorage,
): Promise<QKeepNetworkSettings> {
  const saved = await storage.get<QKeepNetworkSettings>(NETWORK_SETTINGS_STORAGE_KEY)
  if (!saved) return { ...MAINNET_OFFCHAIN_PRESET }
  // Migrate stale presets from older builds (local testnet default, SC mainnet):
  // only mainnet-offchain and user-custom configs survive; everything else
  // falls back to the mainnet off-chain default.
  if (saved.preset !== 'mainnet-offchain' && saved.preset !== 'custom') {
    return { ...MAINNET_OFFCHAIN_PRESET }
  }
  const merged: QKeepNetworkSettings = {
    ...MAINNET_OFFCHAIN_PRESET,
    ...saved,
    fallbackRpcUrls: Array.isArray(saved.fallbackRpcUrls)
      ? saved.fallbackRpcUrls
      : MAINNET_OFFCHAIN_PRESET.fallbackRpcUrls,
  }
  merged.vaultMode = resolveVaultMode(merged)
  // While SC custody is hidden, a stale vaultMode:'contract' in saved settings
  // must not keep contract mode (100M deposit floor) alive.
  if (!SHOW_SC_CUSTODY_MODE) {
    merged.vaultMode = 'offchain'
  }
  return merged
}

export async function saveNetworkSettings(
  settings: QKeepNetworkSettings,
  storage: KeyValueStorage = extensionStorage,
): Promise<void> {
  await storage.set(NETWORK_SETTINGS_STORAGE_KEY, settings)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizeUrlList(settings: QKeepNetworkSettings): string[] {
  const raw = [settings.primaryRpcUrl, ...settings.fallbackRpcUrls]
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const clean = item.trim().replace(/\/+$/, '')
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    // If a `/qubic` JSON-RPC URL is configured on a host that serves `/live/v1/*` REST
    // (such as https://rpc.qubic.org/qubic), automatically include its base origin right after.
    if (clean.endsWith('/qubic')) {
      const originBase = clean.slice(0, -'/qubic'.length)
      if (originBase && !seen.has(originBase)) {
        seen.add(originBase)
        out.push(originBase)
      }
    }
  }
  return out
}

function normalizeArchiveUrlList(settings: QKeepNetworkSettings): string[] {
  const queryUrl = settings.queryApiBaseUrl?.trim() ?? ''
  if (!queryUrl) {
    return normalizeUrlList(settings)
  }
  return normalizeUrlList({
    ...settings,
    primaryRpcUrl: queryUrl,
    fallbackRpcUrls: [settings.primaryRpcUrl, ...settings.fallbackRpcUrls],
  })
}

interface RawQueryTransactionJson {
  hash?: string
  txHash?: string
  source?: string
  sourceId?: string
  from?: string
  destination?: string
  destId?: string
  to?: string
  amount?: string | number
  tickNumber?: number | string
  tick?: number | string
  timestamp?: string | number
  inputType?: number | string
  inputSize?: number | string
  inputData?: string | null
  signature?: string | null
  moneyFlew?: boolean | null
}

function parseTimestampToMs(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const num = Number(raw)
  if (Number.isFinite(num) && num > 0) {
    return num < 10_000_000_000 ? num * 1000 : num
  }
  const parsed = Date.parse(String(raw))
  return Number.isFinite(parsed) ? parsed : null
}

function mapRawQueryTransaction(raw: RawQueryTransactionJson): ArchivedTransactionRecord {
  const hash = String(raw.hash ?? raw.txHash ?? '').trim()
  const source = String(raw.source ?? raw.sourceId ?? raw.from ?? '').trim()
  const destination = String(raw.destination ?? raw.destId ?? raw.to ?? '').trim()
  const amountStr = String(raw.amount ?? '0').trim()
  let amountQu = 0n
  try {
    amountQu = BigInt(amountStr || '0')
  } catch {
    amountQu = 0n
  }
  const tickNumber = Number(raw.tickNumber ?? raw.tick ?? 0)
  const inputType = Number(raw.inputType ?? 0)
  const rawData = typeof raw.inputData === 'string' ? raw.inputData : ''
  const declaredSize = Number(raw.inputSize ?? 0)
  const inputBytes = decodeRpcInputData(rawData, declaredSize)
  const inputSize = declaredSize > 0 ? declaredSize : inputBytes.byteLength
  const signature64 = decodeRpcSignature64(raw.signature)
  const moneyFlew = typeof raw.moneyFlew === 'boolean' ? raw.moneyFlew : null

  return {
    hash,
    source,
    destination,
    amountQu,
    tickNumber,
    timestampMs: parseTimestampToMs(raw.timestamp),
    inputType,
    inputSize,
    inputBytes,
    signature64,
    moneyFlew,
  }
}

function matchesClientSideTxFilters(
  tx: ArchivedTransactionRecord,
  params: GetIdentityTransactionsParams,
): boolean {
  const cleanId = params.identity.trim()
  if (tx.source !== cleanId && tx.destination !== cleanId) return false
  if (params.sourceFilter && tx.source !== params.sourceFilter.trim()) return false
  if (params.destinationFilter && tx.destination !== params.destinationFilter.trim()) return false
  if (params.inputTypeFilter !== undefined && tx.inputType !== params.inputTypeFilter) return false
  if (params.minTick !== undefined && tx.tickNumber < params.minTick) return false
  if (params.maxTick !== undefined && tx.tickNumber > params.maxTick) return false
  return true
}

function isJsonRpcEndpoint(url: string): boolean {
  return url.endsWith('/qubic')
}

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url)
}

function randomUint32Nonce(): number {
  const arr = new Uint32Array(1)
  crypto.getRandomValues(arr)
  return (arr[0]! || 1) >>> 0
}

export class QKeepRpcClient {
  private readonly settings: QKeepNetworkSettings
  private readonly fetchImpl: typeof fetch

  constructor(settings: QKeepNetworkSettings, fetchImpl: typeof fetch = fetch) {
    this.settings = settings
    // Chrome invokes native fetch with a strict receiver: calling it as a method of
    // this object throws "Illegal invocation" (Window/WorkerGlobalScope context).
    // Tests passed anyway because mocks ignore `this` - bind to the global receiver.
    this.fetchImpl = fetchImpl.bind(globalThis)
  }

  get contractIndex(): number {
    return this.settings.contractIndex
  }

  private async postJsonRpc<T>(endpoint: string, method: string, params: unknown[]): Promise<T> {
    const resp = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
    })
    if (!resp.ok) {
      // MINOR-1: preserve the body so a JSON-RPC proxy returning HTTP 400 with
      // the node's max-tick error still matches the retry regex.
      const errBody = await resp.text().catch(() => '')
      throw new Error(
        `JSON-RPC HTTP ${resp.status} from ${endpoint}${errBody ? `: ${errBody.slice(0, 300)}` : ''}`,
      )
    }
    const payload = (await resp.json()) as {
      result?: T
      error?: { code?: number; message?: string } | string
    }
    if (payload.error) {
      const msg =
        typeof payload.error === 'string'
          ? payload.error
          : payload.error.message || JSON.stringify(payload.error)
      throw new Error(`JSON-RPC ${method} error: ${msg}`)
    }
    if (payload.result === undefined) {
      throw new Error(`JSON-RPC ${method} missing result from ${endpoint}`)
    }
    return payload.result
  }

  private async withFallback<T>(opName: string, fn: (endpoint: string) => Promise<T>): Promise<T> {
    const endpoints = normalizeUrlList(this.settings)
    if (endpoints.length === 0) {
      throw new Error('No RPC endpoints configured')
    }
    const errors: string[] = []
    for (const ep of endpoints) {
      try {
        return await fn(ep)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        errors.push(`${ep}: ${message}`)
      }
    }
    throw new Error(`${opName} failed across all RPC endpoints (${errors.join(' | ')})`)
  }

  private async withArchiveFallback<T>(
    opName: string,
    fn: (endpoint: string) => Promise<T>,
  ): Promise<T> {
    const endpoints = normalizeArchiveUrlList(this.settings)
    if (endpoints.length === 0) {
      throw new Error('No RPC/Archive endpoints configured')
    }
    const errors: string[] = []
    for (const ep of endpoints) {
      try {
        return await fn(ep)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        errors.push(`${ep}: ${message}`)
      }
    }
    throw new Error(`${opName} failed across all RPC endpoints (${errors.join(' | ')})`)
  }

  async getTickSnapshot(): Promise<ChainTickSnapshot> {
    return this.withFallback('getTickSnapshot', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const [epochRes, tickNum] = await Promise.all([
          this.postJsonRpc<{ epoch?: number; currentTick?: number; initialTick?: number }>(
            endpoint,
            'qubic_getCurrentEpoch',
            [],
          ),
          this.postJsonRpc<number | string>(endpoint, 'qubic_getTickNumber', []),
        ])
        const tick = Number(tickNum || epochRes?.currentTick || 0)
        const epoch = Number(epochRes?.epoch ?? 0)
        const initialTick = Number(epochRes?.initialTick ?? 0)
        if (!Number.isFinite(tick) || tick <= 0) {
          throw new Error(`Invalid tick ${String(tickNum)} from ${endpoint}`)
        }
        return {
          tick,
          epoch,
          ...(initialTick > 0 ? { initialTick } : {}),
          endpointUsed: endpoint,
        }
      }

      const resp = await this.fetchImpl(`${endpoint}/live/v1/tick-info`)
      if (!resp.ok) {
        throw new Error(`REST tick-info HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as {
        tickInfo?: { tick?: number; epoch?: number; initialTick?: number }
        tick?: number
        epoch?: number
        initialTick?: number
      }
      const tick = Number(data.tickInfo?.tick ?? data.tick ?? 0)
      const epoch = Number(data.tickInfo?.epoch ?? data.epoch ?? 0)
      const initialTick = Number(data.tickInfo?.initialTick ?? data.initialTick ?? 0)
      if (!Number.isFinite(tick) || tick <= 0) {
        throw new Error(`REST tick-info returned non-positive tick (${tick})`)
      }
      return {
        tick,
        epoch,
        ...(initialTick > 0 ? { initialTick } : {}),
        endpointUsed: endpoint,
      }
    })
  }

  async getBalance(identity: string): Promise<AccountBalanceSnapshot> {
    const cleanId = identity.trim()
    // Validate address format upfront
    addressToPublicKey32(cleanId)

    return this.withFallback('getBalance', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const res = await this.postJsonRpc<{
          balance?: string | number
          incomingAmount?: string | number
          outgoingAmount?: string | number
          currentTick?: number
          latestIncomingTransferTick?: number
          latestOutgoingTransferTick?: number
          numberOfIncomingTransfers?: number
          numberOfOutgoingTransfers?: number
        }>(endpoint, 'qubic_getBalance', [cleanId])
        const incoming = BigInt(res.incomingAmount ?? res.balance ?? 0)
        const outgoing = BigInt(res.outgoingAmount ?? 0)
        const balance =
          res.balance !== undefined ? BigInt(res.balance) : incoming - outgoing
        return {
          identity: cleanId,
          balanceQu: balance,
          incomingAmountQu: incoming,
          outgoingAmountQu: outgoing,
          tick: Number(res.currentTick ?? 0),
          ...(res.latestIncomingTransferTick !== undefined
            ? { latestIncomingTransferTick: Number(res.latestIncomingTransferTick) }
            : {}),
          ...(res.latestOutgoingTransferTick !== undefined
            ? { latestOutgoingTransferTick: Number(res.latestOutgoingTransferTick) }
            : {}),
          ...(res.numberOfIncomingTransfers !== undefined
            ? { numberOfIncomingTransfers: Number(res.numberOfIncomingTransfers) }
            : {}),
          ...(res.numberOfOutgoingTransfers !== undefined
            ? { numberOfOutgoingTransfers: Number(res.numberOfOutgoingTransfers) }
            : {}),
          endpointUsed: endpoint,
        }
      }

      const resp = await this.fetchImpl(`${endpoint}/live/v1/balances/${cleanId}`)
      if (!resp.ok) {
        throw new Error(`REST balances HTTP ${resp.status}`)
      }
      const json = (await resp.json()) as {
        balance?: {
          id?: string
          balance?: string | number
          incomingAmount?: string | number
          outgoingAmount?: string | number
          validForTick?: number
          latestIncomingTransferTick?: number
          latestOutgoingTransferTick?: number
          numberOfIncomingTransfers?: number
          numberOfOutgoingTransfers?: number
        }
      }
      const b = json.balance ?? {}
      const incoming = BigInt(b.incomingAmount ?? b.balance ?? 0)
      const outgoing = BigInt(b.outgoingAmount ?? 0)
      const balance = b.balance !== undefined ? BigInt(b.balance) : incoming - outgoing
      return {
        identity: cleanId,
        balanceQu: balance,
        incomingAmountQu: incoming,
        outgoingAmountQu: outgoing,
        tick: Number(b.validForTick ?? 0),
        ...(b.latestIncomingTransferTick !== undefined
          ? { latestIncomingTransferTick: Number(b.latestIncomingTransferTick) }
          : {}),
        ...(b.latestOutgoingTransferTick !== undefined
          ? { latestOutgoingTransferTick: Number(b.latestOutgoingTransferTick) }
          : {}),
        ...(b.numberOfIncomingTransfers !== undefined
          ? { numberOfIncomingTransfers: Number(b.numberOfIncomingTransfers) }
          : {}),
        ...(b.numberOfOutgoingTransfers !== undefined
          ? { numberOfOutgoingTransfers: Number(b.numberOfOutgoingTransfers) }
          : {}),
        endpointUsed: endpoint,
      }
    })
  }

  /**
   * Executes a read-only Qubic smart contract function query (`funcNumber` / `inputType`)
   * over either Bob JSON-RPC (`POST .../qubic`, `qubic_querySmartContract` with async nonce polling)
   * or Qubic Live REST (`POST .../live/v1/querySmartContract`).
   */
  async querySmartContract(
    funcNumber: number,
    inputBytes: Uint8Array,
    scIndex = this.settings.contractIndex,
  ): Promise<Uint8Array> {
    return this.withFallback(`querySmartContract(fn=${funcNumber})`, async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const nonce = randomUint32Nonce()
        const hexData = bytesToHex(inputBytes, false)
        for (let attempt = 0; attempt < 25; attempt++) {
          const res = await this.postJsonRpc<{
            nonce?: number
            data?: string | null
            pending?: boolean
            error?: string | null
          }>(endpoint, 'qubic_querySmartContract', [
            {
              nonce,
              scIndex,
              funcNumber,
              data: hexData,
            },
          ])

          if (res.error) {
            throw new Error(`Bob SC query error: ${res.error}`)
          }
          if (typeof res.data === 'string' && res.data.length > 0) {
            return hexToBytes(res.data)
          }
          if (res.pending || res.data == null) {
            await sleep(120)
            continue
          }
          break
        }
        throw new Error(`Bob SC query timed out waiting for async response from ${endpoint}`)
      }

      const resp = await this.fetchImpl(`${endpoint}/live/v1/querySmartContract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractIndex: scIndex,
          inputType: funcNumber,
          inputSize: inputBytes.byteLength,
          requestData: inputBytes.byteLength > 0 ? bytesToBase64(inputBytes) : '',
        }),
      })
      if (!resp.ok) {
        throw new Error(`REST querySmartContract HTTP ${resp.status}`)
      }
      const json = (await resp.json()) as { responseData?: string }
      if (!json.responseData) {
        return new Uint8Array(0)
      }
      return base64ToBytes(json.responseData)
    })
  }

  /**
   * Broadcasts a signed Qubic transaction.
   * On localhost testnet configurations, fans out across configured local endpoints
   * (e.g. Bob `:50420/qubic` + core-lite `:41841`) so transactions land reliably even
   * when Bob's BM relay link is idle in AIO dev kit.
   */
  async broadcastTransaction(signedTxBytes: Uint8Array): Promise<BroadcastReceipt> {
    const computedTxId = await transactionIdFromBytes(signedTxBytes)
    const endpoints = normalizeUrlList(this.settings)
    if (endpoints.length === 0) {
      throw new Error('No RPC endpoints configured')
    }

    const allLocal = endpoints.every(isLocalhostUrl)
    const errors: string[] = []
    let firstSuccess: BroadcastReceipt | null = null

    for (const endpoint of endpoints) {
      try {
        let rawResponse: unknown
        if (isJsonRpcEndpoint(endpoint)) {
          const hexWith0x = `0x${bytesToHex(signedTxBytes, false)}`
          rawResponse = await this.postJsonRpc<unknown>(endpoint, 'qubic_broadcastTransaction', [
            hexWith0x,
          ])
        } else {
          const resp = await this.fetchImpl(`${endpoint}/live/v1/broadcast-transaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              encodedTransaction: bytesToBase64(signedTxBytes),
            }),
          })
          if (!resp.ok) {
            const errBody = await resp.text()
            // MINOR-1: 300-char headroom so wrapped node errors like
            // "Target tick: X ... should be greater than max tick: Y" survive
            // verbatim for the max-tick retry regex (120 left only ~26 chars
            // of slack against pretty-printed / extra-key responses).
            throw new Error(`REST broadcast HTTP ${resp.status}: ${errBody.slice(0, 300)}`)
          }
          rawResponse = await resp.json()
        }

        if (!firstSuccess) {
          firstSuccess = {
            txId: computedTxId,
            endpointUsed: endpoint,
            rawResponse,
          }
        }
        // On remote mainnet/custom networks, stop immediately after the first accepted broadcast.
        // On local AIO testnet, continue delivering to sibling local endpoints (:50420 + :41841).
        if (!allLocal) {
          return firstSuccess
        }
      } catch (err) {
        errors.push(`${endpoint}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (firstSuccess) {
      return firstSuccess
    }
    throw new Error(`Broadcast failed across all RPC endpoints (${errors.join(' | ')})`)
  }

  // -------------------------------------------------------------------------
  // Typed QKeep read-only contract queries
  // -------------------------------------------------------------------------

  async getVault(principalIdentity: string): Promise<DecodedVaultView> {
    const pk32 = addressToPublicKey32(principalIdentity)
    const raw = await this.querySmartContract(
      QKeepFunctionId.getVault,
      encodePrincipalQueryInput(pk32),
    )
    if (raw.byteLength === 0) {
      return decodeGetVaultOutput(new Uint8Array(160))
    }
    return decodeGetVaultOutput(raw)
  }

  async getVaultContactBlobs(principalIdentity: string): Promise<DecodedVaultContactBlobs> {
    const pk32 = addressToPublicKey32(principalIdentity)
    const raw = await this.querySmartContract(
      QKeepFunctionId.getVaultContactBlobs,
      encodePrincipalQueryInput(pk32),
    )
    if (raw.byteLength === 0) {
      return decodeGetVaultContactBlobsOutput(new Uint8Array(422))
    }
    return decodeGetVaultContactBlobsOutput(raw)
  }

  async getProtocolStats(): Promise<DecodedProtocolStats> {
    const raw = await this.querySmartContract(
      QKeepFunctionId.getProtocolStats,
      encodeGetProtocolStatsInput(),
    )
    return decodeGetProtocolStatsOutput(raw)
  }

  async getHeirCommitment(principal: string | Uint8Array): Promise<DecodedHeirCommitment> {
    const pk32 = typeof principal === 'string' ? addressToPublicKey32(principal) : principal
    const raw = await this.querySmartContract(
      QKeepFunctionId.getHeirCommitment,
      encodePrincipalQueryInput(pk32),
    )
    if (raw.byteLength === 0) {
      return decodeGetHeirCommitmentOutput(new Uint8Array(SIZEOF_GET_HEIR_COMMITMENT_OUTPUT))
    }
    return decodeGetHeirCommitmentOutput(raw)
  }

  async checkRelayerHealth(): Promise<{ configured: boolean; healthy: boolean; detail: string }> {
    const url = this.settings.relayerHealthUrl.trim()
    if (!url) {
      return { configured: false, healthy: false, detail: 'No relayer health URL configured' }
    }
    try {
      const resp = await this.fetchImpl(url, { method: 'GET' })
      if (!resp.ok) {
        return { configured: true, healthy: false, detail: `HTTP ${resp.status}` }
      }
      return { configured: true, healthy: true, detail: 'Relayer reachable' }
    } catch (err) {
      return {
        configured: true,
        healthy: false,
        detail: err instanceof Error ? err.message : 'Unreachable',
      }
    }
  }

  // -------------------------------------------------------------------------
  // Off-Chain Archive / Query V1 & Bob JSON-RPC Liveness Observation Methods
  // -------------------------------------------------------------------------

  async getLastProcessedTick(): Promise<ArchiverLastProcessedTick> {
    return this.withArchiveFallback('getLastProcessedTick', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const [epochRes, tickNum] = await Promise.all([
          this.postJsonRpc<{ epoch?: number; currentTick?: number; initialTick?: number }>(
            endpoint,
            'qubic_getCurrentEpoch',
            [],
          ),
          this.postJsonRpc<number | string>(endpoint, 'qubic_getTickNumber', []),
        ])
        const tickNumber = Number(tickNum || epochRes?.currentTick || 0)
        if (!Number.isFinite(tickNumber) || tickNumber <= 0) {
          throw new Error(`Invalid Bob tickNumber ${String(tickNum)} from ${endpoint}`)
        }
        return {
          tickNumber,
          epoch: Number(epochRes?.epoch ?? 0),
          intervalInitialTick: Number(epochRes?.initialTick ?? 0),
          endpointUsed: endpoint,
        }
      }

      const resp = await this.fetchImpl(`${endpoint}/query/v1/getLastProcessedTick`)
      if (!resp.ok) {
        throw new Error(`REST getLastProcessedTick HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as {
        tickNumber?: number | string
        epoch?: number | string
        intervalInitialTick?: number | string
        lastProcessedTick?: {
          tickNumber?: number | string
          epoch?: number | string
          intervalInitialTick?: number | string
        }
      }
      const inner = data.lastProcessedTick ?? data
      const tickNumber = Number(inner.tickNumber ?? 0)
      if (!Number.isFinite(tickNumber) || tickNumber <= 0) {
        throw new Error(`REST getLastProcessedTick returned invalid tick (${tickNumber})`)
      }
      return {
        tickNumber,
        epoch: Number(inner.epoch ?? 0),
        intervalInitialTick: Number(inner.intervalInitialTick ?? 0),
        endpointUsed: endpoint,
      }
    })
  }

  async getProcessedTickIntervals(): Promise<ProcessedTickInterval[]> {
    return this.withArchiveFallback('getProcessedTickIntervals', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const [curEpochRes, curTickRaw] = await Promise.all([
          this.postJsonRpc<{
            epoch?: number
            initialTick?: number
            endTick?: number
            finalTick?: number
            currentTick?: number
          }>(endpoint, 'qubic_getCurrentEpoch', []),
          this.postJsonRpc<number | string>(endpoint, 'qubic_getTickNumber', []),
        ])
        const curEpoch = Number(curEpochRes?.epoch ?? 0)
        const curTick = Number(curTickRaw || curEpochRes?.currentTick || 0)
        if (curEpoch <= 0) return []

        const startEp = Math.max(1, curEpoch - 16)
        const queries: Array<Promise<ProcessedTickInterval | null>> = []
        for (let ep = startEp; ep <= curEpoch; ep++) {
          queries.push(
            this.postJsonRpc<{
              epoch?: number
              initialTick?: number
              endTick?: number
              finalTick?: number
              currentTick?: number
            }>(endpoint, 'qubic_getEpochInfo', [ep])
              .then((info) => {
                const firstTick = Number(info?.initialTick ?? 0)
                const lastTick = Number(
                  info?.endTick || info?.finalTick || info?.currentTick || (ep === curEpoch ? curTick : 0),
                )
                if (firstTick <= 0 || lastTick < firstTick) return null
                return { epoch: Number(info?.epoch ?? ep), firstTick, lastTick }
              })
              .catch(() => null),
          )
        }
        const resolved = await Promise.all(queries)
        return resolved.filter((item): item is ProcessedTickInterval => item !== null)
      }

      const resp = await this.fetchImpl(`${endpoint}/query/v1/getProcessedTickIntervals`)
      if (!resp.ok) {
        throw new Error(`REST getProcessedTickIntervals HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as
        | Array<{
            epoch?: number | string
            firstTick?: number | string
            lastTick?: number | string
            initialTick?: number | string
            endTick?: number | string
          }>
        | {
            processedTickIntervals?: Array<{
              epoch?: number | string
              firstTick?: number | string
              lastTick?: number | string
              initialTick?: number | string
              endTick?: number | string
            }>
          }

      const rawList = Array.isArray(data) ? data : (data.processedTickIntervals ?? [])
      const out: ProcessedTickInterval[] = []
      for (const item of rawList) {
        const epoch = Number(item.epoch ?? 0)
        const firstTick = Number(item.firstTick ?? item.initialTick ?? 0)
        const lastTick = Number(item.lastTick ?? item.endTick ?? 0)
        if (epoch > 0 && firstTick > 0 && lastTick >= firstTick) {
          out.push({ epoch, firstTick, lastTick })
        }
      }
      return out
    })
  }

  async getTickEpoch(tickNumber: number): Promise<number> {
    if (!Number.isSafeInteger(tickNumber) || tickNumber <= 0) {
      throw new RangeError(`Invalid tickNumber: ${tickNumber}`)
    }
    return this.withArchiveFallback(`getTickEpoch(${tickNumber})`, async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const res = await this.postJsonRpc<{ epoch?: number }>(
          endpoint,
          'qubic_getTickByNumber',
          [tickNumber],
        )
        const epoch = Number(res?.epoch ?? 0)
        if (epoch <= 0) {
          throw new Error(`Bob qubic_getTickByNumber returned epoch ${epoch}`)
        }
        return epoch
      }

      const resp = await this.fetchImpl(`${endpoint}/query/v1/getTickData`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tickNumber }),
      })
      if (!resp.ok) {
        throw new Error(`REST getTickData HTTP ${resp.status}`)
      }
      const json = (await resp.json()) as {
        tickData?: { epoch?: number | string }
        epoch?: number | string
      }
      const epoch = Number(json.tickData?.epoch ?? json.epoch ?? 0)
      if (epoch <= 0) {
        throw new Error(`REST getTickData missing epoch for tick ${tickNumber}`)
      }
      return epoch
    })
  }

  async getTransactionByHash(txHash: string): Promise<ArchivedTransactionRecord | null> {
    const cleanHash = txHash.trim().toLowerCase()
    if (!cleanHash) return null

    return this.withArchiveFallback('getTransactionByHash', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const res = await this.postJsonRpc<RawQueryTransactionJson | null>(
          endpoint,
          'qubic_getTransactionByHash',
          [cleanHash],
        )
        if (!res) return null
        const mapped = mapRawQueryTransaction({ ...res, hash: res.hash || res.txHash || cleanHash })
        return mapped.tickNumber > 0 ? mapped : null
      }

      const resp = await this.fetchImpl(`${endpoint}/query/v1/getTransactionByHash`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hash: cleanHash }),
      })
      if (resp.status === 404) {
        return null
      }
      if (!resp.ok) {
        throw new Error(`REST getTransactionByHash HTTP ${resp.status}`)
      }
      const json = (await resp.json()) as
        | (RawQueryTransactionJson & { transaction?: RawQueryTransactionJson })
        | null
      if (!json) return null
      const inner = json.transaction ?? json
      const mapped = mapRawQueryTransaction({
        ...inner,
        hash: inner.hash || inner.txHash || cleanHash,
      })
      return mapped.tickNumber > 0 ? mapped : null
    })
  }

  async getTransactionsForIdentity(
    params: GetIdentityTransactionsParams,
  ): Promise<IdentityTransactionsPage> {
    const cleanId = params.identity.trim()
    addressToPublicKey32(cleanId)

    const offset = Math.max(0, Math.trunc(params.offset ?? 0))
    const size = Math.max(1, Math.min(250, Math.trunc(params.size ?? 100)))

    return this.withArchiveFallback('getTransactionsForIdentity', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const rpcParams: unknown[] = [cleanId]
        if (params.minTick !== undefined || params.maxTick !== undefined) {
          rpcParams.push(params.minTick ?? 0)
        }
        if (params.maxTick !== undefined) {
          rpcParams.push(params.maxTick)
        }

        const transfers = await this.postJsonRpc<
          Array<{
            txHash?: string
            hash?: string
            source?: string
            destination?: string
            amount?: string | number
            tick?: number
            timestamp?: number | string
            success?: boolean
          }>
        >(endpoint, 'qubic_getTransfers', rpcParams)

        const list = Array.isArray(transfers) ? transfers : []
        const seenHashes = new Set<string>()
        const candidates: typeof list = []
        for (const t of list) {
          const h = String(t.txHash ?? t.hash ?? '').trim().toLowerCase()
          if (!h || seenHashes.has(h)) continue
          const tick = Number(t.tick ?? 0)
          if (params.minTick !== undefined && tick < params.minTick) continue
          if (params.maxTick !== undefined && tick > params.maxTick) continue
          seenHashes.add(h)
          candidates.push(t)
        }

        const sorted = candidates.sort((a, b) => Number(b.tick ?? 0) - Number(a.tick ?? 0))
        const slice = sorted.slice(offset, offset + size)
        const detailed = await Promise.all(
          slice.map(async (item) => {
            const h = String(item.txHash ?? item.hash ?? '').trim().toLowerCase()
            const detail = await this.postJsonRpc<RawQueryTransactionJson | null>(
              endpoint,
              'qubic_getTransactionByHash',
              [h],
            ).catch(() => null)
            if (detail) {
              return mapRawQueryTransaction({
                ...detail,
                hash: detail.hash || detail.txHash || h,
                timestamp: detail.timestamp ?? item.timestamp,
                moneyFlew:
                  detail.moneyFlew ??
                  (typeof item.success === 'boolean' ? item.success : null),
              })
            }
            return mapRawQueryTransaction({
              hash: h,
              source: item.source,
              destination: item.destination,
              amount: item.amount,
              tickNumber: item.tick,
              timestamp: item.timestamp,
              inputType: 0,
              inputSize: 0,
              inputData: '',
              moneyFlew: typeof item.success === 'boolean' ? item.success : null,
            })
          }),
        )

        const filtered = detailed.filter((tx) => matchesClientSideTxFilters(tx, params))
        const curTick = await this.postJsonRpc<number | string>(
          endpoint,
          'qubic_getTickNumber',
          [],
        ).catch(() => 0)

        return {
          validForTick: Number(curTick || 0),
          totalHits: sorted.length,
          from: offset,
          size,
          rawReturnedCount: slice.length,
          transactions: filtered,
          endpointUsed: endpoint,
        }
      }

      // Query V1 REST: POST /query/v1/getTransactionsForIdentity
      const filters: Record<string, string> = {}
      if (params.sourceFilter) filters.source = params.sourceFilter.trim()
      if (params.destinationFilter) filters.destination = params.destinationFilter.trim()
      if (params.inputTypeFilter !== undefined) {
        filters.inputType = String(params.inputTypeFilter)
      }
      const hasFilters = Object.keys(filters).length > 0

      const ranges: Record<string, Record<string, string>> = {}
      if (params.minTick !== undefined || params.maxTick !== undefined) {
        ranges.tickNumber = {
          ...(params.minTick !== undefined ? { gte: String(params.minTick) } : {}),
          ...(params.maxTick !== undefined ? { lte: String(params.maxTick) } : {}),
        }
      }
      const hasRanges = Object.keys(ranges).length > 0

      const postQuery = (includeFilters: boolean) =>
        this.fetchImpl(`${endpoint}/query/v1/getTransactionsForIdentity`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identity: cleanId,
            ...(includeFilters && hasFilters ? { filters } : {}),
            ...(hasRanges ? { ranges } : {}),
            pagination: { offset, size },
          }),
        })

      let resp = await postQuery(true)
      // Spec §4.2 defensive rule: if an archive mirror rejects `filters` with HTTP 400,
      // retry once without `filters` and rely on mandatory client-side filter enforcement.
      if (resp.status === 400 && hasFilters) {
        resp = await postQuery(false)
      }
      if (!resp.ok) {
        throw new Error(`REST getTransactionsForIdentity HTTP ${resp.status}`)
      }

      const json = (await resp.json()) as {
        validForTick?: number | string
        hits?: {
          total?: number | string
          from?: number | string
          size?: number | string
        }
        transactions?: RawQueryTransactionJson[]
      }

      const rawTxs = Array.isArray(json.transactions) ? json.transactions : []
      const mapped = rawTxs.map(mapRawQueryTransaction)
      const filtered = mapped.filter((tx) => matchesClientSideTxFilters(tx, params))

      return {
        validForTick: Number(json.validForTick ?? 0),
        totalHits: Number(json.hits?.total ?? rawTxs.length),
        from: Number(json.hits?.from ?? offset),
        size: Number(json.hits?.size ?? size),
        rawReturnedCount: rawTxs.length,
        transactions: filtered,
        endpointUsed: endpoint,
      }
    })
  }
}
