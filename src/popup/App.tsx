import { Check, Copy, KeyRound, Lock, RefreshCw, Settings, Shield } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  clearCachedSessionSeed,
  clearEncryptedKeystore,
  hasCachedSessionUnlock,
  loadKeystoreMetadata,
  type KeystorePublicMetadata,
} from '../lib/keystore/vault-keystore'
import { type DecodedProtocolStats } from '../lib/qkeep/codec'
import { type VaultView } from '../lib/qkeep/offchain-types'
import { createVaultViewProvider, type VaultViewSnapshot } from '../lib/qkeep/vault-provider'
import {
  MAINNET_OFFCHAIN_PRESET,
  loadNetworkSettings,
  QKeepRpcClient,
  resolveVaultMode,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'
import { HeirClaimTab } from './HeirClaimTab'
import { OnboardingView } from './OnboardingView'
import { SettingsTab } from './SettingsTab'
import { VaultDashboardTab } from './VaultDashboardTab'

type PopupTab = 'vault' | 'claim' | 'settings'

export function App() {
  const [booting, setBooting] = useState(true)
  const [keystoreMeta, setKeystoreMeta] = useState<KeystorePublicMetadata | null>(null)
  const [guestHeirMode, setGuestHeirMode] = useState(false)
  const [settings, setSettings] = useState<QKeepNetworkSettings>(MAINNET_OFFCHAIN_PRESET)
  const [activeTab, setActiveTab] = useState<PopupTab>('vault')
  const [sessionPassphrase, setSessionPassphrase] = useState('')
  const [sessionUnlocked, setSessionUnlocked] = useState(false)
  const [importSeedMode, setImportSeedMode] = useState(false)

  const [vault, setVault] = useState<VaultView | null>(null)
  const [protocolStats, setProtocolStats] = useState<DecodedProtocolStats | null>(null)
  const [walletBalanceQu, setWalletBalanceQu] = useState<bigint | null>(null)
  const [currentEpoch, setCurrentEpoch] = useState(0)
  const [currentTick, setCurrentTick] = useState(0)
  const [currentEpochInitialTick, setCurrentEpochInitialTick] = useState<number | undefined>(
    undefined,
  )
  const [epochIntervals, setEpochIntervals] = useState<VaultViewSnapshot['intervals']>(undefined)
  const [rpcOnline, setRpcOnline] = useState<boolean | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [copiedId, setCopiedId] = useState(false)

  // Bumped whenever the active identity changes; an in-flight syncChainState
  // whose generation is stale must not write the replaced identity's data.
  const syncSeqRef = useRef(0)

  const syncChainState = useCallback(
    async (
      meta: KeystorePublicMetadata | null,
      net: QKeepNetworkSettings,
      forceFullRescan = false,
    ) => {
      const seq = ++syncSeqRef.current
      const rpc = new QKeepRpcClient(net)
      if (!meta) {
        try {
          const tickSnap = await rpc.getTickSnapshot()
          if (syncSeqRef.current !== seq) return // stale — identity changed mid-flight
          setCurrentTick(tickSnap.tick)
          if (tickSnap.epoch > 0) setCurrentEpoch(tickSnap.epoch)
          setCurrentEpochInitialTick(tickSnap.initialTick)
          setRpcOnline(true)
        } catch {
          setRpcOnline(false)
        }
        return
      }

      setRefreshing(true)
      try {
        const provider = createVaultViewProvider(rpc, net)
        const snap = await provider.getVaultView(meta.identity, { forceFullRescan })
        if (syncSeqRef.current !== seq) return // stale identity sync — discard
        setVault(snap.vault)
        setProtocolStats(snap.protocolStats)
        setWalletBalanceQu(snap.walletBalanceQu)
        if (snap.currentEpoch > 0) setCurrentEpoch(snap.currentEpoch)
        if (snap.currentTick > 0) setCurrentTick(snap.currentTick)
        setCurrentEpochInitialTick(snap.currentEpochInitialTick)
        setEpochIntervals(snap.intervals)
        setRpcOnline(true)

        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          void chrome.runtime.sendMessage({ type: 'QKEEP_SYNC_NOW' }).catch(() => undefined)
        }
      } catch {
        if (syncSeqRef.current === seq) setRpcOnline(false)
      } finally {
        if (syncSeqRef.current === seq) setRefreshing(false)
      }
    },
    [],
  )

  useEffect(() => {
    void (async () => {
      const [meta, net] = await Promise.all([loadKeystoreMetadata(), loadNetworkSettings()])
      setKeystoreMeta(meta)
      setSettings(net)
      if (meta) {
        const unlocked = await hasCachedSessionUnlock(meta.identity)
        setSessionUnlocked(unlocked)
      }
      setBooting(false)
      await syncChainState(meta, net)
    })()
  }, [syncChainState])

  async function handleLockSession() {
    await clearCachedSessionSeed()
    setSessionUnlocked(false)
    setSessionPassphrase('')
  }

  async function wipeActiveIdentityState() {
    // Invalidate any in-flight sync so the replaced identity's data cannot land
    syncSeqRef.current += 1
    const hadIdentity = keystoreMeta !== null
    try {
      // Per-identity caches and global monitor state may still hold the old
      // seed's data (balances, pending txs, kit seals, heir-address metadata)
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        const all = await chrome.storage.local.get(null)
        const staleKeys = Object.keys(all).filter(
          (k) =>
            (k.startsWith('qkeep.offchain.') ||
              k.startsWith('qkeep.vault.uxmeta') ||
              k.startsWith('qkeep.monitor.')) &&
            // Sealed heir-kit blobs are per-identity namespaced (never leak
            // across seeds); keeping them means "Re-download heir kit" still
            // works when the user re-imports the same seed.
            !k.includes('.kitrecovery.'),
        )
        if (staleKeys.length > 0) await chrome.storage.local.remove(staleKeys)
      }
    } catch {
      // best-effort; the keystore removal below is the contract
    }
    await clearEncryptedKeystore()
    if (hadIdentity && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      void chrome.runtime.sendMessage({ type: 'QKEEP_SYNC_NOW' }).catch(() => undefined)
    }
  }

  async function handleImportSeed() {
    if (
      !window.confirm(
        'Replace the current vault?\n\nThe current vault seed will be removed from this browser. Make sure it is backed up before continuing.',
      )
    )
      return
    await wipeActiveIdentityState()
    setKeystoreMeta(null)
    setSessionUnlocked(false)
    setSessionPassphrase('')
    setVault(null)
    setWalletBalanceQu(null)
    setProtocolStats(null)
    setActiveTab('vault')
    setImportSeedMode(true)
  }

  async function handleCopyIdentity() {
    if (!keystoreMeta) return
    await navigator.clipboard.writeText(keystoreMeta.identity)
    setCopiedId(true)
    setTimeout(() => setCopiedId(false), 1800)
  }

  if (booting) {
    return (
      <div className="flex min-h-[600px] items-center justify-center bg-slate-950 text-xs text-slate-400">
        Loading QKeep Vault...
      </div>
    )
  }

  const isOffchain = resolveVaultMode(settings) === 'offchain'
  const networkSubtitle =
    settings.preset === 'mainnet-offchain'
      ? 'Mainnet • Direct Custody'
      : settings.preset === 'mainnet'
        ? 'Mainnet'
        : settings.preset === 'local-testnet'
          ? isOffchain
            ? 'Testnet'
            : 'Testnet :50420'
          : isOffchain
            ? 'Custom RPC'
            : 'Custom RPC'

  return (
    <div className="flex min-h-[600px] w-[420px] flex-col bg-slate-950 text-slate-100">
      {/* Top Header */}
      <header className="flex items-center justify-between border-b border-slate-800/90 bg-slate-900/95 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <img src="icons/icon-128.png?v=small1" alt="QKeep" className="h-7 w-7 rounded-lg" />
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-bold tracking-tight text-white">QKeep</span>
              {!isOffchain && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-emerald-400">
                  SC #{settings.contractIndex}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  rpcOnline === null
                    ? 'bg-slate-500'
                    : rpcOnline
                      ? 'bg-emerald-400'
                      : 'bg-rose-500'
                }`}
              />
              <span>{networkSubtitle}</span>
            </div>
          </div>
        </div>

        {keystoreMeta && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleImportSeed()}
              title="Import existing seed / switch address"
              className="rounded-lg border border-slate-800 bg-slate-950 p-1.5 text-slate-300 hover:border-emerald-500/40 hover:bg-slate-800 hover:text-emerald-400"
            >
              <KeyRound className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleCopyIdentity()}
              title={keystoreMeta.identity}
              className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-[10px] text-slate-300 hover:border-slate-700"
            >
              <span>
                {keystoreMeta.identity.slice(0, 6)}…{keystoreMeta.identity.slice(-4)}
              </span>
              {copiedId ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3 text-slate-500" />
              )}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void syncChainState(keystoreMeta, settings)}
              title="Refresh chain state"
              className="rounded-lg border border-slate-800 bg-slate-950 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            {sessionUnlocked && (
              <button
                type="button"
                onClick={() => void handleLockSession()}
                title="Lock session (clears cached seed from browser memory)"
                className="rounded-lg border border-slate-800 bg-slate-950 p-1.5 text-amber-400 hover:border-amber-500/40 hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </header>

      {/* Main Content */}
      {!keystoreMeta && !guestHeirMode ? (
        <main className="flex-1 overflow-y-auto">
          <OnboardingView
            initialMode={importSeedMode ? 'raw-seed' : 'create'}
            settings={settings}
            onSettingsChanged={(next) => {
              setSettings(next)
              void syncChainState(null, next)
            }}
            onOpenHeirClaim={() => {
              setGuestHeirMode(true)
              setActiveTab('claim')
            }}
            onCompleted={(meta, pass) => {
              setKeystoreMeta(meta)
              setSessionPassphrase(pass)
              setSessionUnlocked(true)
              setImportSeedMode(false)
              void syncChainState(meta, settings)
            }}
          />
        </main>
      ) : (
        <>
          <main className="flex-1 overflow-y-auto">
            {activeTab === 'vault' &&
              (keystoreMeta ? (
                <VaultDashboardTab
                  identity={keystoreMeta.identity}
                  walletBalanceQu={walletBalanceQu}
                  currentEpoch={currentEpoch}
                  currentTick={currentTick}
                  currentEpochInitialTick={currentEpochInitialTick}
                  epochIntervals={epochIntervals}
                  vault={vault}
                  protocolStats={protocolStats}
                  settings={settings}
                  sessionPassphrase={sessionPassphrase}
                  sessionUnlocked={sessionUnlocked}
                  onSessionPassphrase={setSessionPassphrase}
                  onSessionUnlocked={setSessionUnlocked}
                  onWalletBalanceUpdated={setWalletBalanceQu}
                  onRefresh={(forceFull) => syncChainState(keystoreMeta, settings, forceFull)}
                />
              ) : (
                <OnboardingView
                  settings={settings}
                  onSettingsChanged={(next) => {
                    setSettings(next)
                    void syncChainState(null, next)
                  }}
                  onCompleted={(meta, pass) => {
                    setKeystoreMeta(meta)
                    setGuestHeirMode(false)
                    setSessionPassphrase(pass)
                    setSessionUnlocked(true)
                    setImportSeedMode(false)
                    void syncChainState(meta, settings)
                  }}
                />
              ))}
            {activeTab === 'claim' && (
              <HeirClaimTab
                currentEpoch={currentEpoch}
                settings={settings}
                sessionPassphrase={sessionPassphrase}
                sessionUnlocked={sessionUnlocked}
                onSessionPassphrase={setSessionPassphrase}
                onSessionUnlocked={setSessionUnlocked}
              />
            )}
            {activeTab === 'settings' && (
              <SettingsTab
                keystoreMeta={keystoreMeta}
                settings={settings}
                sessionPassphrase={sessionPassphrase}
                sessionUnlocked={sessionUnlocked}
                onSessionPassphrase={setSessionPassphrase}
                onSessionUnlocked={setSessionUnlocked}
                onSettingsSaved={async (next) => {
                  setSettings(next)
                  await syncChainState(keystoreMeta, next)
                }}
                onKeystoreCleared={async () => {
                  await wipeActiveIdentityState()
                  setKeystoreMeta(null)
                  setGuestHeirMode(false)
                  setSessionPassphrase('')
                  setSessionUnlocked(false)
                  setVault(null)
                  setWalletBalanceQu(null)
                  setProtocolStats(null)
                  setActiveTab('vault')
                }}
              />
            )}
          </main>

          {/* Bottom Tab Navigation */}
          <nav className="grid grid-cols-3 border-t border-slate-800 bg-slate-900/95 p-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setActiveTab('vault')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition ${
                activeTab === 'vault'
                  ? 'bg-emerald-600/20 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span>{keystoreMeta ? 'My Vault' : 'Create Vault'}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('claim')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition ${
                activeTab === 'claim'
                  ? 'bg-emerald-600/20 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Heir Claim</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition ${
                activeTab === 'settings'
                  ? 'bg-emerald-600/20 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              <span>Network</span>
            </button>
          </nav>
        </>
      )}
    </div>
  )
}
