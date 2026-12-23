import { describe, expect, it } from 'vitest'
import { buildStandaloneSettings } from '../heir/standalone-settings'
import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  resolveVaultMode,
} from '../lib/rpc/client'

describe('standalone heir claim tool RPC settings builder', () => {
  it('defaults to mainnet-offchain preset on https://rpc.qubic.org', () => {
    const net = buildStandaloneSettings({ preset: 'mainnet-offchain' })
    expect(net.preset).toBe('mainnet-offchain')
    expect(resolveVaultMode(net)).toBe('offchain')
    expect(net.primaryRpcUrl).toBe(MAINNET_OFFCHAIN_PRESET.primaryRpcUrl)
    expect(net.tickOffset).toBe(MAINNET_OFFCHAIN_PRESET.tickOffset)
  })

  it('switches cleanly to local-testnet off-chain preset and custom archive URLs', () => {
    const localNet = buildStandaloneSettings({ preset: 'local-testnet' })
    expect(localNet.preset).toBe('local-testnet')
    expect(resolveVaultMode(localNet)).toBe('offchain')
    expect(localNet.primaryRpcUrl).toBe(LOCAL_TESTNET_PRESET.primaryRpcUrl)

    const customNet = buildStandaloneSettings({
      preset: 'custom',
      rpcUrlInput: 'https://archive.example.org/',
    })
    expect(customNet.preset).toBe('custom')
    expect(resolveVaultMode(customNet)).toBe('offchain')
    expect(customNet.primaryRpcUrl).toBe('https://archive.example.org')
    expect(customNet.queryApiBaseUrl).toBeUndefined()
  })
})
