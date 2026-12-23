import { ArrowRight, Check, Copy, QrCode, RefreshCw, Sparkles } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useState } from 'react'
import { formatQu, MIN_VAULT_DEPOSIT_QU } from '../lib/qkeep/constants'
import { QKeepRpcClient, resolveVaultMode, type QKeepNetworkSettings } from '../lib/rpc/client'

interface FundWizardProps {
  identity: string
  walletBalanceQu: bigint | null
  settings: QKeepNetworkSettings
  mode: 'prefund' | 'topup'
  depositAmountText: string
  onDepositAmountChange: (value: string) => void
  onBalancePolled?: (balanceQu: bigint) => void
  onPrimaryAction: () => void | Promise<void>
  busy?: boolean
}

export function FundWizard({
  identity,
  walletBalanceQu,
  settings,
  mode,
  depositAmountText,
  onDepositAmountChange,
  onBalancePolled,
  onPrimaryAction,
  busy = false,
}: FundWizardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string>('')
  const [copied, setCopied] = useState(false)
  const [polling, setPolling] = useState(false)
  const [liveBalanceQu, setLiveBalanceQu] = useState<bigint | null>(walletBalanceQu)

  useEffect(() => {
    setLiveBalanceQu(walletBalanceQu)
  }, [walletBalanceQu])

  useEffect(() => {
    let active = true
    void QRCode.toDataURL(identity, {
      width: 140,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url)
      })
      .catch(() => {
        if (active) setQrDataUrl('')
      })
    return () => {
      active = false
    }
  }, [identity])

  useEffect(() => {
    let active = true
    const rpc = new QKeepRpcClient(settings)

    async function pollOnce() {
      if (!active) return
      setPolling(true)
      try {
        const snap = await rpc.getBalance(identity)
        if (active) {
          setLiveBalanceQu(snap.balanceQu)
          onBalancePolled?.(snap.balanceQu)
        }
      } catch {
        // Ignore transient poll failure
      } finally {
        if (active) setPolling(false)
      }
    }

    const timer = setInterval(() => {
      void pollOnce()
    }, 8000)

    return () => {
      active = false
      clearInterval(timer)
    }
  }, [identity, settings, onBalancePolled])

  async function handleManualPoll() {
    setPolling(true)
    try {
      const rpc = new QKeepRpcClient(settings)
      const snap = await rpc.getBalance(identity)
      setLiveBalanceQu(snap.balanceQu)
      onBalancePolled?.(snap.balanceQu)
    } catch {
      // Ignore error
    } finally {
      setPolling(false)
    }
  }

  async function handleCopy() {
    await navigator.clipboard.writeText(identity)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const isOffchain = resolveVaultMode(settings) === 'offchain'
  const readyToDeposit = isOffchain
    ? liveBalanceQu !== null && liveBalanceQu > 0n
    : liveBalanceQu !== null && liveBalanceQu >= MIN_VAULT_DEPOSIT_QU

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/90 p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold text-slate-200">
          <QrCode className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            {mode === 'prefund'
              ? 'Send Qu to Your QKeep Address'
              : isOffchain
                ? 'Fund Your Off-Chain Vault Address'
                : 'Fund or Top Up Vault (Resets Heartbeat)'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void handleManualPoll()}
          title="Check wallet balance now"
          className="flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
        >
          <RefreshCw className={`h-2.5 w-2.5 ${polling ? 'animate-spin text-emerald-400' : ''}`} />
          <span>{polling ? 'Checking...' : 'Check'}</span>
        </button>
      </div>

      <p className="text-[10px] leading-relaxed text-slate-400">
        {isOffchain ? (
          <>
            Any exchange or wallet that sends Qubic (QU) works. Off-chain mode has{' '}
            <span className="font-semibold text-emerald-300">no minimum deposit (0 Qu floor)</span>{' '}
            — funds sit directly in your vault address and are automatically covered.
          </>
        ) : (
          <>
            Any exchange that supports Qubic (QU) withdrawals works. Minimum vault deposit:{' '}
            <span className="font-mono text-slate-200">{formatQu(MIN_VAULT_DEPOSIT_QU)}</span>.
          </>
        )}
      </p>

      <div className="flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/90 p-2.5">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt="Principal Qubic deposit QR code"
            className="h-[104px] w-[104px] shrink-0 rounded-md bg-white p-1"
          />
        ) : (
          <div className="flex h-[104px] w-[104px] shrink-0 items-center justify-center rounded-md bg-slate-900 text-[10px] text-slate-500">
            QR...
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-slate-500">
            Your Qubic Address
          </div>
          <div className="break-all font-mono text-[10px] leading-tight text-emerald-300">
            {identity}
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'Address Copied' : 'Copy Address'}</span>
          </button>
        </div>
      </div>

      {/* Live balance watcher status */}
      <div
        className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] ${
          readyToDeposit
            ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-200'
            : 'border-slate-800 bg-slate-950/60 text-slate-300'
        }`}
      >
        <span className="flex items-center gap-1.5">
          {readyToDeposit && <Sparkles className="h-3.5 w-3.5 text-emerald-400" />}
          <span>Live Balance:</span>
        </span>
        <span className="font-mono font-semibold">
          {liveBalanceQu !== null ? formatQu(liveBalanceQu) : 'Polling...'}
        </span>
      </div>

      {/* Amount + one-click action */}
      {isOffchain ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onPrimaryAction()}
          className={`flex w-full items-center justify-center gap-1 rounded-lg px-3 py-2 font-semibold text-white transition disabled:opacity-50 ${
            readyToDeposit
              ? 'bg-emerald-500 shadow-lg shadow-emerald-950/70 hover:bg-emerald-400'
              : 'bg-emerald-700 hover:bg-emerald-600'
          }`}
        >
          <span>
            {mode === 'prefund'
              ? readyToDeposit
                ? 'Next: Anchor Off-Chain Vault'
                : 'Anchor First (0 Qu) or Fund Anytime'
              : 'Done — Refresh Vault Balance'}
          </span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      ) : (
        <div className="flex gap-2">
          <input
            type="text"
            value={depositAmountText}
            onChange={(e) => onDepositAmountChange(e.target.value)}
            placeholder="Amount in Qu"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void onPrimaryAction()}
            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 font-semibold text-white transition disabled:opacity-50 ${
              readyToDeposit
                ? 'animate-pulse bg-emerald-500 shadow-lg shadow-emerald-950/70 hover:bg-emerald-400'
                : 'bg-emerald-700 hover:bg-emerald-600'
            }`}
          >
            <span>{mode === 'prefund' ? 'Next: Lock' : busy ? 'Sending...' : 'Deposit'}</span>
            {mode === 'prefund' && <ArrowRight className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
    </div>
  )
}
