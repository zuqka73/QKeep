import { addressToPublicKey32, transactionIdFromBytes } from './rpc-helpers'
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

export const NETWORK_SETTINGS_STORAGE_KEY = 'qkeep.network.settings.v1'

export type NetworkPresetId = 'local-testnet' | 'mainnet' | 'custom'

export interface QKeepNetworkSettings {
  preset: NetworkPresetId
  networkLabel: string
  primaryRpcUrl: string
  fallbackRpcUrls: string[]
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
  endpointUsed: string
}

export interface AccountBalanceSnapshot {
  identity: string
  balanceQu: bigint
  incomingAmountQu: bigint
  outgoingAmountQu: bigint
  tick: number
  endpointUsed: string
}

export interface BroadcastReceipt {
  txId: string
  endpointUsed: string
  rawResponse: unknown
}

export const LOCAL_TESTNET_PRESET: QKeepNetworkSettings = {
  preset: 'local-testnet',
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

export const MAINNET_PRESET: QKeepNetworkSettings = {
  preset: 'mainnet',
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

export async function loadNetworkSettings(
  storage: KeyValueStorage = extensionStorage,
): Promise<QKeepNetworkSettings> {
  const saved = await storage.get<QKeepNetworkSettings>(NETWORK_SETTINGS_STORAGE_KEY)
  if (!saved) return { ...LOCAL_TESTNET_PRESET }
  return {
    ...LOCAL_TESTNET_PRESET,
    ...saved,
    fallbackRpcUrls: Array.isArray(saved.fallbackRpcUrls)
      ? saved.fallbackRpcUrls
      : LOCAL_TESTNET_PRESET.fallbackRpcUrls,
  }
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
      throw new Error(`JSON-RPC HTTP ${resp.status} from ${endpoint}`)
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

  async getTickSnapshot(): Promise<ChainTickSnapshot> {
    return this.withFallback('getTickSnapshot', async (endpoint) => {
      if (isJsonRpcEndpoint(endpoint)) {
        const [epochRes, tickNum] = await Promise.all([
          this.postJsonRpc<{ epoch?: number; currentTick?: number }>(
            endpoint,
            'qubic_getCurrentEpoch',
            [],
          ),
          this.postJsonRpc<number | string>(endpoint, 'qubic_getTickNumber', []),
        ])
        const tick = Number(tickNum || epochRes?.currentTick || 0)
        const epoch = Number(epochRes?.epoch ?? 0)
        if (!Number.isFinite(tick) || tick <= 0) {
          throw new Error(`Invalid tick ${String(tickNum)} from ${endpoint}`)
        }
        return { tick, epoch, endpointUsed: endpoint }
      }

      const resp = await this.fetchImpl(`${endpoint}/live/v1/tick-info`)
      if (!resp.ok) {
        throw new Error(`REST tick-info HTTP ${resp.status}`)
      }
      const data = (await resp.json()) as {
        tickInfo?: { tick?: number; epoch?: number }
        tick?: number
        epoch?: number
      }
      const tick = Number(data.tickInfo?.tick ?? data.tick ?? 0)
      const epoch = Number(data.tickInfo?.epoch ?? data.epoch ?? 0)
      if (!Number.isFinite(tick) || tick <= 0) {
        throw new Error(`REST tick-info returned non-positive tick (${tick})`)
      }
      return { tick, epoch, endpointUsed: endpoint }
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
            throw new Error(`REST broadcast HTTP ${resp.status}: ${errBody.slice(0, 120)}`)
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
}
