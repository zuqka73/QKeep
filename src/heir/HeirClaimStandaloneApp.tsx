import {
  ChevronDown,
  ChevronUp,
  Globe,
  Info,
  RefreshCw,
  Shield,
  Terminal,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  QKeepRpcClient,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'
import { HeirClaimTab } from '../popup/HeirClaimTab'
import {
  buildStandaloneSettings,
  type StandalonePresetChoice,
} from './standalone-settings'

export function HeirClaimStandaloneApp() {
  const [presetChoice, setPresetChoice] = useState<StandalonePresetChoice>('mainnet-offchain')
  const [rpcUrlInput, setRpcUrlInput] = useState(MAINNET_OFFCHAIN_PRESET.primaryRpcUrl)
  const [settings, setSettings] = useState<QKeepNetworkSettings>(MAINNET_OFFCHAIN_PRESET)

  const [currentEpoch, setCurrentEpoch] = useState(0)
  const [currentTick, setCurrentTick] = useState(0)
  const [rpcStatus, setRpcStatus] = useState<'checking' | 'online' | 'offline'>('checking')
  const [rpcError, setRpcError] = useState<string | null>(null)
  const [showCorsHelp, setShowCorsHelp] = useState(false)

  const probeNetwork = useCallback(async (targetSettings: QKeepNetworkSettings) => {
    setRpcStatus('checking')
    setRpcError(null)
    try {
      const rpc = new QKeepRpcClient(targetSettings)
      const snap = await rpc.getTickSnapshot()
      if (snap.epoch > 0) setCurrentEpoch(snap.epoch)
      if (snap.tick > 0) setCurrentTick(snap.tick)
      setRpcStatus('online')
    } catch (err) {
      setRpcStatus('offline')
      const msg = err instanceof Error ? err.message : String(err)
      setRpcError(msg)
      if (typeof window !== 'undefined' && window.location?.protocol === 'file:') {
        setShowCorsHelp(true)
      }
    }
  }, [])

  useEffect(() => {
    void probeNetwork(MAINNET_OFFCHAIN_PRESET)
  }, [probeNetwork])

  function handleSelectPreset(nextPreset: StandalonePresetChoice) {
    setPresetChoice(nextPreset)
    const defaultUrl =
      nextPreset === 'mainnet-offchain'
        ? MAINNET_OFFCHAIN_PRESET.primaryRpcUrl
        : nextPreset === 'local-testnet'
          ? LOCAL_TESTNET_PRESET.primaryRpcUrl
          : rpcUrlInput
    setRpcUrlInput(defaultUrl)
    const nextSettings = buildStandaloneSettings({
      preset: nextPreset,
      rpcUrlInput: defaultUrl,
    })
    setSettings(nextSettings)
    void probeNetwork(nextSettings)
  }

  function handleApplyCustomUrl() {
    const nextSettings = buildStandaloneSettings({
      preset: presetChoice,
      rpcUrlInput,
    })
    setSettings(nextSettings)
    void probeNetwork(nextSettings)
  }

  return (
    <div className="min-h-screen bg-slate-950 px-3 py-6 text-slate-100">
      <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
        {/* Standalone Top Header */}
        <header className="rounded-2xl border border-slate-800/90 bg-slate-900/95 p-4 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                <Shield className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <h1 className="text-sm font-bold tracking-tight text-white">
                    QKeep Heir Claim Tool
                  </h1>
                  <span className="rounded bg-emerald-950/80 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300 ring-1 ring-emerald-500/30">
                    STANDALONE HTML
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Zero-install Qubic inheritance recovery • 100% client-side key derivation
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={rpcStatus === 'checking'}
              onClick={() => void probeNetwork(settings)}
              title="Check RPC status"
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[10px] text-slate-300 hover:border-slate-700 hover:bg-slate-800 disabled:opacity-50"
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  rpcStatus === 'checking'
                    ? 'bg-amber-400'
                    : rpcStatus === 'online'
                      ? 'bg-emerald-400'
                      : 'bg-rose-500'
                }`}
              />
              <span>
                {rpcStatus === 'checking'
                  ? 'Connecting...'
                  : rpcStatus === 'online'
                    ? `Ep ${currentEpoch || '—'} • #${currentTick ? currentTick.toLocaleString() : '—'}`
                    : 'RPC Offline'}
              </span>
              <RefreshCw
                className={`h-3 w-3 text-slate-400 ${rpcStatus === 'checking' ? 'animate-spin' : ''}`}
              />
            </button>
          </div>

          {/* RPC Selector Bar */}
          <div className="mt-3.5 space-y-2 border-t border-slate-800/80 pt-3 text-xs">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span className="flex items-center gap-1 font-medium text-slate-300">
                <Globe className="h-3 w-3 text-emerald-400" />
                <span>Qubic RPC &amp; Archive Endpoint</span>
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => handleSelectPreset('mainnet-offchain')}
                  className={`rounded px-2 py-0.5 font-medium transition ${
                    presetChoice === 'mainnet-offchain'
                      ? 'bg-emerald-600/25 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Mainnet
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectPreset('local-testnet')}
                  className={`rounded px-2 py-0.5 font-medium transition ${
                    presetChoice === 'local-testnet'
                      ? 'bg-emerald-600/25 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Local Testnet
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectPreset('custom')}
                  className={`rounded px-2 py-0.5 font-medium transition ${
                    presetChoice === 'custom'
                      ? 'bg-emerald-600/25 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Custom
                </button>
              </div>
            </div>

            <div className="flex gap-1.5">
              <input
                type="url"
                value={rpcUrlInput}
                onChange={(e) => {
                  setRpcUrlInput(e.target.value)
                  if (
                    e.target.value.trim() !== MAINNET_OFFCHAIN_PRESET.primaryRpcUrl &&
                    e.target.value.trim() !== LOCAL_TESTNET_PRESET.primaryRpcUrl
                  ) {
                    setPresetChoice('custom')
                  }
                }}
                placeholder="https://rpc.qubic.org"
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleApplyCustomUrl}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-[11px] font-semibold text-emerald-300 hover:bg-slate-700"
              >
                Connect
              </button>
            </div>

            {rpcError && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-200">
                Could not reach <code className="font-mono">{settings.primaryRpcUrl}</code> ({rpcError}
                ). Check your internet connection or see the local file CORS note below.
              </div>
            )}
          </div>
        </header>

        {/* Core Heir Claim Flow */}
        <main className="overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-950 shadow-xl">
          <HeirClaimTab
            currentEpoch={currentEpoch}
            settings={settings}
            standalone={true}
          />
        </main>

        {/* Security & Browser CORS Troubleshooting Footer ([VERIFY: #6]) */}
        <footer className="rounded-2xl border border-slate-800/80 bg-slate-900/70 p-3.5 text-[11px] text-slate-400">
          <button
            type="button"
            onClick={() => setShowCorsHelp((prev) => !prev)}
            className="flex w-full items-center justify-between text-left font-medium text-slate-300 hover:text-white"
          >
            <span className="flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 text-emerald-400" />
              <span>Local Security &amp; Browser CORS Fallback (file:// origins)</span>
            </span>
            {showCorsHelp ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showCorsHelp && (
            <div className="mt-2.5 space-y-2 border-t border-slate-800/80 pt-2.5 text-[10px] leading-relaxed text-slate-400">
              <p>
                <strong className="text-slate-200">Zero Server Custody:</strong> All AES-256-GCM /
                Argon2id key unwrapping, KangarooTwelve commitment verification, and FourQ SchnorrQ
                transaction signing happen locally inside this self-contained HTML file. Your{' '}
                <code className="text-slate-300">Heir_Recovery_Kit.json</code> never leaves your
                device.
              </p>
              <p>
                <strong className="text-slate-200">
                  Opening from <code className="font-mono">file://</code> (USB drive / local disk):
                </strong>{' '}
                Some browsers restrict cross-origin <code className="font-mono">POST</code> requests
                from <code className="font-mono">Origin: null</code> (<code className="font-mono">file://</code>).
                If connection to <code className="font-mono">https://rpc.qubic.org</code> fails when
                double-clicking this file directly, serve this folder locally over{' '}
                <code className="font-mono">http://localhost</code> with one command:
              </p>
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[10px] text-emerald-300">
                <Terminal className="h-3 w-3 shrink-0 text-slate-500" />
                <span>python3 -m http.server 8080</span>
              </div>
              <p>
                Then open{' '}
                <code className="font-mono text-slate-300">
                  http://localhost:8080/QKeep_Heir_Claim_Tool.html
                </code>{' '}
                (or run <code className="font-mono text-slate-300">npx serve .</code>, or load the
                QKeep Chromium extension and select{' '}
                <em className="text-slate-300">Claim an Inheritance — Heir Mode</em>).
              </p>
            </div>
          )}
        </footer>
      </div>
    </div>
  )
}
