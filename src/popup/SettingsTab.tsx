import { AlertTriangle, Flame, RefreshCw, Save, Server, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { clearEncryptedKeystore, type KeystorePublicMetadata } from '../lib/keystore/vault-keystore'
import { submitBurnForQKeepReserveTx } from '../lib/qkeep/transactions'
import { clearOffchainObservationCache } from '../lib/qkeep/vault-provider'
import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  MAINNET_PRESET,
  QKeepRpcClient,
  resolveVaultMode,
  saveNetworkSettings,
  type QKeepNetworkSettings,
  type QKeepVaultMode,
} from '../lib/rpc/client'

interface SettingsTabProps {
  keystoreMeta: KeystorePublicMetadata | null
  settings: QKeepNetworkSettings
  sessionPassphrase: string
  sessionUnlocked: boolean
  onSessionPassphrase: (pass: string) => void
  onSessionUnlocked: (unlocked: boolean) => void
  onSettingsSaved: (next: QKeepNetworkSettings) => Promise<void>
  onKeystoreCleared: () => void
}

export function SettingsTab({
  keystoreMeta,
  settings,
  sessionPassphrase,
  sessionUnlocked,
  onSessionPassphrase,
  onSessionUnlocked,
  onSettingsSaved,
  onKeystoreCleared,
}: SettingsTabProps) {
  const [draft, setDraft] = useState<QKeepNetworkSettings>(settings)
  const [fallbacksText, setFallbacksText] = useState(settings.fallbackRpcUrls.join('\n'))
  const [burnAmountQu, setBurnAmountQu] = useState('100000000')
  const [passphraseInput, setPassphraseInput] = useState(sessionPassphrase)
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const rpc = useMemo(() => new QKeepRpcClient(draft), [draft])
  const draftMode = resolveVaultMode(draft)
  const isOffchain = draftMode === 'offchain'

  function applyPreset(preset: QKeepNetworkSettings) {
    setDraft({ ...preset })
    setFallbacksText(preset.fallbackRpcUrls.join('\n'))
    setSavedNotice(null)
    setError(null)
  }

  function setMode(nextMode: QKeepVaultMode) {
    setDraft({
      ...draft,
      vaultMode: nextMode,
      contractIndex: nextMode === 'contract' ? draft.contractIndex || 30 : 0,
    })
    setSavedNotice(null)
  }

  async function handleSave() {
    setError(null)
    if (!draft.primaryRpcUrl.trim()) {
      setError('Primary RPC URL cannot be empty.')
      return
    }
    if (!isOffchain && (!Number.isSafeInteger(draft.contractIndex) || draft.contractIndex < 1)) {
      setError('Contract index must be a positive integer in Smart Contract mode (default 30).')
      return
    }
    const next: QKeepNetworkSettings = {
      ...draft,
      vaultMode: draftMode,
      primaryRpcUrl: draft.primaryRpcUrl.trim(),
      queryApiBaseUrl: draft.queryApiBaseUrl?.trim() || undefined,
      fallbackRpcUrls: fallbacksText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    }
    await saveNetworkSettings(next)
    await onSettingsSaved(next)
    setSavedNotice(
      isOffchain
        ? 'Off-Chain Mainnet configuration saved.'
        : 'Network & contract configuration saved.',
    )
  }

  async function handleForceColdStartRescan() {
    setError(null)
    setBusy(true)
    try {
      if (keystoreMeta) {
        await clearOffchainObservationCache(keystoreMeta.identity)
      }
      await onSettingsSaved(draft)
      setSavedNotice('Cleared local observation cache and reconciled fresh from chain archive.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cold-start rescan failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleSeedFeeReserve() {
    setError(null)
    setSavedNotice(null)
    const pass = sessionUnlocked ? undefined : (sessionPassphrase || passphraseInput).trim()
    if (!sessionUnlocked && !pass) {
      setError('Enter your keystore passphrase to sign QUtil.BurnQubicForContract.')
      return
    }
    if (pass) {
      onSessionPassphrase(pass)
    }
    setBusy(true)
    try {
      const res = await submitBurnForQKeepReserveTx({
        passphrase: pass,
        rpc,
        settings: draft,
        burnAmountQu: BigInt(burnAmountQu.replace(/[,\s_]/g, '')),
      })
      onSessionUnlocked(true)
      setSavedNotice(
        `Contract #${draft.contractIndex} fee reserve funded (txId: ${res.receipt.txId})`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fee reserve burn failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleResetIdentity() {
    await clearEncryptedKeystore()
    onKeystoreCleared()
  }

  return (
    <div className="space-y-3 p-3.5 text-xs">
      {/* Presets & Mode Selector */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3">
        <div className="mb-2 flex items-center gap-1.5 font-semibold text-slate-200">
          <Server className="h-3.5 w-3.5 text-emerald-400" />
          <span>Qubic Network &amp; Vault Mode</span>
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => applyPreset(MAINNET_OFFCHAIN_PRESET)}
            className={`rounded-lg border px-2 py-1.5 text-left transition ${
              draft.preset === 'mainnet-offchain'
                ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <div className="font-semibold leading-tight">Mainnet</div>
            <div className="text-[9px] text-emerald-400">Off-Chain • Live</div>
          </button>

          <button
            type="button"
            onClick={() => applyPreset(LOCAL_TESTNET_PRESET)}
            className={`rounded-lg border px-2 py-1.5 text-left transition ${
              draft.preset === 'local-testnet'
                ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <div className="font-semibold leading-tight">Testnet</div>
            <div className="text-[9px] text-slate-400">:50420 • AIO</div>
          </button>

          <button
            type="button"
            onClick={() => applyPreset(MAINNET_PRESET)}
            title="Enforced smart-contract tier — dormant until QKeep SC #32+ is voted onto mainnet"
            className={`rounded-lg border px-2 py-1.5 text-left transition ${
              draft.preset === 'mainnet'
                ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <div className="font-semibold leading-tight">Mainnet SC</div>
            <div className="text-[9px] text-amber-400/90">Dormant Tier</div>
          </button>
        </div>

        {/* Engine tier toggle */}
        <div className="mt-2.5">
          <div className="mb-1 text-[10px] text-slate-400">Vault Custody &amp; State Engine</div>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-950 p-1 text-[10px]">
            <button
              type="button"
              onClick={() => setMode('offchain')}
              className={`rounded-md py-1.5 font-semibold transition ${
                isOffchain
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              Off-Chain (Zero SC)
            </button>
            <button
              type="button"
              onClick={() => setMode('contract')}
              className={`rounded-md py-1.5 font-semibold transition ${
                !isOffchain
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              Smart Contract (Enforced)
            </button>
          </div>
        </div>

        {!isOffchain && draft.preset === 'mainnet' && draft.contractIndex === 30 && (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/40 p-2 text-[10px] text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Mainnet SC #30 is <strong>QTREAT</strong>. Switch to{' '}
              <strong>Mainnet Off-Chain</strong> to run QKeep on mainnet today until QKeep SC #32+
              is voted in.
            </span>
          </div>
        )}

        <div className="mt-2.5 space-y-2">
          <div>
            <label className="block text-[10px] text-slate-400">
              Primary RPC URL ({isOffchain ? 'Live & Query REST base or Bob /qubic' : 'JSON-RPC /qubic or Live REST base'})
            </label>
            <input
              type="text"
              value={draft.primaryRpcUrl}
              onChange={(e) =>
                setDraft({ ...draft, preset: 'custom', primaryRpcUrl: e.target.value })
              }
              className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
            />
          </div>

          {isOffchain && (
            <div>
              <label className="block text-[10px] text-slate-400">
                Archive Query API Base URL (optional override for `/query/v1/*`)
              </label>
              <input
                type="text"
                value={draft.queryApiBaseUrl ?? ''}
                onChange={(e) => setDraft({ ...draft, queryApiBaseUrl: e.target.value })}
                placeholder="Auto-derived from Primary RPC (https://rpc.qubic.org)"
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-[10px] text-slate-200"
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] text-slate-400">
              Fallback RPC Endpoints (one per line)
            </label>
            <textarea
              rows={2}
              value={fallbacksText}
              onChange={(e) => setFallbacksText(e.target.value)}
              className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 p-2 font-mono text-[10px] text-slate-200"
            />
          </div>

          <div className={isOffchain ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'}>
            {!isOffchain && (
              <div>
                <label className="block text-[10px] text-slate-400">
                  QKeep Contract Index (Default 30)
                </label>
                <input
                  type="number"
                  min={1}
                  value={draft.contractIndex}
                  onChange={(e) =>
                    setDraft({ ...draft, contractIndex: Number(e.target.value) || 30 })
                  }
                  className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
                />
              </div>
            )}
            <div>
              <label className="block text-[10px] text-slate-400">
                Target Tick Offset (+2..60)
              </label>
              <input
                type="number"
                min={2}
                max={60}
                value={draft.tickOffset}
                onChange={(e) => setDraft({ ...draft, tickOffset: Number(e.target.value) || 10 })}
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          {!isOffchain && (
            <div>
              <label className="block text-[10px] text-slate-400">
                Primary Relayer X25519 PubKey (optional 64-hex for contact encryption)
              </label>
              <input
                type="text"
                value={draft.primaryRelayerPubKeyHex}
                onChange={(e) => setDraft({ ...draft, primaryRelayerPubKeyHex: e.target.value })}
                placeholder="64 hex chars (leave blank for 0-byte contact ciphertext)"
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-[10px] text-slate-200"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleSave()}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-500"
          >
            <Save className="h-3.5 w-3.5" />
            <span>Save Network Settings</span>
          </button>

          {isOffchain && keystoreMeta && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleForceColdStartRescan()}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
              <span>Force Cold-Start Chain Rescan</span>
            </button>
          )}
        </div>
      </div>

      {/* Contract Reserve Utility (hidden in off-chain mode) */}
      {!isOffchain && keystoreMeta && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
          <div className="flex items-center gap-1.5 font-semibold text-amber-300">
            <Flame className="h-3.5 w-3.5" />
            <span>Seed QKeep Execution / OC Reserve (QUtil #4)</span>
          </div>
          <p className="text-[10px] text-slate-400">
            Invokes{' '}
            <code className="text-slate-300">
              QUtil.BurnQubicForContract({draft.contractIndex})
            </code>{' '}
            so OC notifications have free Spectrum surplus above locked vault custody.
          </p>
          {!sessionUnlocked && !sessionPassphrase && (
            <input
              type="password"
              value={passphraseInput}
              onChange={(e) => setPassphraseInput(e.target.value)}
              placeholder="Keystore passphrase"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px]"
            />
          )}
          <div className="flex gap-2">
            <input
              type="text"
              value={burnAmountQu}
              onChange={(e) => setBurnAmountQu(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSeedFeeReserve()}
              className="rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              Burn for SC #{draft.contractIndex}
            </button>
          </div>
        </div>
      )}

      {/* Stored Identity Info */}
      {keystoreMeta && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-300">{keystoreMeta.label}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
              {keystoreMeta.kdf} • {keystoreMeta.seedKind}
            </span>
          </div>
          <div className="break-all font-mono text-[10px] text-slate-400">
            {keystoreMeta.identity}
          </div>
          <button
            type="button"
            onClick={() => void handleResetIdentity()}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/30 py-1.5 font-medium text-rose-300 hover:bg-rose-950/60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Remove Local Keystore &amp; Switch Seed</span>
          </button>
        </div>
      )}

      {savedNotice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-2 text-[11px] text-emerald-300">
          {savedNotice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}
    </div>
  )
}
