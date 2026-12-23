import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  type NetworkPresetId,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'

export type StandalonePresetChoice = 'mainnet-offchain' | 'local-testnet' | 'custom'

export function buildStandaloneSettings(params: {
  preset: StandalonePresetChoice
  rpcUrlInput?: string
}): QKeepNetworkSettings {
  const trimmedUrl = (params.rpcUrlInput ?? '').trim().replace(/\/+$/, '')

  if (params.preset === 'mainnet-offchain') {
    const primary = trimmedUrl || MAINNET_OFFCHAIN_PRESET.primaryRpcUrl
    return {
      ...MAINNET_OFFCHAIN_PRESET,
      preset:
        primary === MAINNET_OFFCHAIN_PRESET.primaryRpcUrl
          ? ('mainnet-offchain' satisfies NetworkPresetId)
          : 'custom',
      vaultMode: 'offchain',
      primaryRpcUrl: primary,
      queryApiBaseUrl:
        primary === MAINNET_OFFCHAIN_PRESET.primaryRpcUrl
          ? MAINNET_OFFCHAIN_PRESET.queryApiBaseUrl
          : undefined,
    }
  }

  if (params.preset === 'local-testnet') {
    const primary = trimmedUrl || LOCAL_TESTNET_PRESET.primaryRpcUrl
    return {
      ...LOCAL_TESTNET_PRESET,
      preset:
        primary === LOCAL_TESTNET_PRESET.primaryRpcUrl
          ? ('local-testnet' satisfies NetworkPresetId)
          : 'custom',
      vaultMode: 'offchain',
      primaryRpcUrl: primary,
    }
  }

  const customPrimary = trimmedUrl || MAINNET_OFFCHAIN_PRESET.primaryRpcUrl
  const isLocalEndpoint =
    customPrimary.includes('127.0.0.1') || customPrimary.includes('localhost')

  return {
    ...MAINNET_OFFCHAIN_PRESET,
    preset: 'custom',
    vaultMode: 'offchain',
    primaryRpcUrl: customPrimary,
    fallbackRpcUrls: [],
    queryApiBaseUrl: undefined,
    tickOffset: isLocalEndpoint ? LOCAL_TESTNET_PRESET.tickOffset : MAINNET_OFFCHAIN_PRESET.tickOffset,
  }
}
