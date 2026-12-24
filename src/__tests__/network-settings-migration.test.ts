import { describe, expect, it } from 'vitest'
import { loadNetworkSettings, MAINNET_OFFCHAIN_PRESET } from '../lib/rpc/client'
import type { QKeepNetworkSettings } from '../lib/rpc/types'
import type { KeyValueStorage } from '../lib/keystore/storage'

const KEY = 'qkeep.network.settings.v1'

class FakeStorage implements KeyValueStorage {
  constructor(private data: Record<string, unknown> = {}) {}
  async get<T>(key: string): Promise<T | undefined> {
    return this.data[key] as T | undefined
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data[key] = value
  }
  async remove(key: string): Promise<void> {
    delete this.data[key]
  }
}

const stale = (over: Partial<QKeepNetworkSettings>): QKeepNetworkSettings => ({
  ...MAINNET_OFFCHAIN_PRESET,
  ...over,
})

describe('loadNetworkSettings stale-config migration', () => {
  it('returns the mainnet off-chain default when nothing is saved', async () => {
    const got = await loadNetworkSettings(new FakeStorage())
    expect(got.preset).toBe('mainnet-offchain')
    expect(got.vaultMode).toBe('offchain')
  })

  it('migrates the old local-testnet default away from testnet', async () => {
    const store = new FakeStorage({
      [KEY]: stale({ preset: 'local-testnet', vaultMode: 'contract', contractIndex: 30 }),
    })
    const got = await loadNetworkSettings(store)
    expect(got.preset).toBe('mainnet-offchain')
    expect(got.vaultMode).toBe('offchain')
    expect(got.contractIndex).not.toBe(30)
  })

  it('migrates the SC-mainnet preset away from contract mode', async () => {
    const store = new FakeStorage({
      [KEY]: stale({ preset: 'mainnet', vaultMode: 'contract' }),
    })
    const got = await loadNetworkSettings(store)
    expect(got.preset).toBe('mainnet-offchain')
    expect(got.vaultMode).toBe('offchain')
  })

  it('forces off-chain mode on a stale contract vaultMode even with the off-chain preset', async () => {
    const store = new FakeStorage({
      [KEY]: stale({ preset: 'mainnet-offchain', vaultMode: 'contract' }),
    })
    const got = await loadNetworkSettings(store)
    expect(got.vaultMode).toBe('offchain')
  })

  it('preserves user-custom endpoints but still forces off-chain mode', async () => {
    const store = new FakeStorage({
      [KEY]: stale({
        preset: 'custom',
        vaultMode: 'contract',
        primaryRpcUrl: 'https://my-rpc.example/qubic',
        fallbackRpcUrls: ['https://my-rpc.example'],
      }),
    })
    const got = await loadNetworkSettings(store)
    expect(got.preset).toBe('custom')
    expect(got.primaryRpcUrl).toBe('https://my-rpc.example/qubic')
    expect(got.vaultMode).toBe('offchain')
  })
})