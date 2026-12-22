import {
  AlertTriangle,
  BellRing,
  Download,
  HeartPulse,
  Lock,
  Plane,
  Plus,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { generateRandomSalt32 } from '../lib/crypto/k12'
import { isValidQubicAddress } from '../lib/crypto/qubic-keys'
import { evaluateVaultDeadline } from '../lib/monitor/deadline'
import { type DecodedProtocolStats, type DecodedVaultView } from '../lib/qkeep/codec'
import {
  DEFAULT_CHALLENGE_EPOCHS,
  DEFAULT_GRACE_EPOCHS,
  DEFAULT_NUDGE_EPOCHS,
  formatQu,
  MIN_VAULT_DEPOSIT_QU,
  VAULT_STATE_LABELS,
  VaultState,
} from '../lib/qkeep/constants'
import { buildHeirRecoveryKit, type HeirRecoveryKitV1 } from '../lib/qkeep/recovery-kit'
import {
  submitCancelAndWithdrawTx,
  submitCreateVaultTx,
  submitDepositTx,
  submitExtendGraceTx,
  submitHeartbeatTx,
  submitTriggerNudgeTx,
  submitUpdateBeneficiaryTx,
} from '../lib/qkeep/transactions'
import { QKeepRpcClient, type QKeepNetworkSettings } from '../lib/rpc/client'

interface VaultDashboardTabProps {
  identity: string
  walletBalanceQu: bigint | null
  currentEpoch: number
  currentTick: number
  vault: DecodedVaultView | null
  protocolStats: DecodedProtocolStats | null
  settings: QKeepNetworkSettings
  sessionPassphrase: string
  onSessionPassphrase: (pass: string) => void
  onRefresh: () => Promise<void>
}

type ActiveManageDrawer = 'none' | 'deposit' | 'vacation' | 'rotate-heir' | 'cancel'

function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function VaultDashboardTab({
  identity,
  walletBalanceQu,
  currentEpoch,
  currentTick,
  vault,
  protocolStats,
  settings,
  sessionPassphrase,
  onSessionPassphrase,
  onRefresh,
}: VaultDashboardTabProps) {
  const [passphraseInput, setPassphraseInput] = useState(sessionPassphrase)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [lastTxBanner, setLastTxBanner] = useState<{ label: string; txId: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<ActiveManageDrawer>('none')

  // Create vault form state
  const [depositInputQu, setDepositInputQu] = useState('1000000000')
  const [heirAddress, setHeirAddress] = useState('')
  const [graceEpochs, setGraceEpochs] = useState(DEFAULT_GRACE_EPOCHS)
  const [nudgeEpochs, setNudgeEpochs] = useState(DEFAULT_NUDGE_EPOCHS)
  const [challengeEpochs, setChallengeEpochs] = useState(DEFAULT_CHALLENGE_EPOCHS)
  const [principalTelegram, setPrincipalTelegram] = useState('')
  const [principalEmail, setPrincipalEmail] = useState('')
  const [heirTelegram, setHeirTelegram] = useState('')
  const [heirEmail, setHeirEmail] = useState('')
  const [showContacts, setShowContacts] = useState(false)

  const [pendingKit, setPendingKit] = useState<{
    kit: HeirRecoveryKitV1
    commitHash32: Uint8Array
    confirmationCode: string
  } | null>(null)
  const [confirmCodeInput, setConfirmCodeInput] = useState('')

  // Manage drawer inputs
  const [topUpQu, setTopUpQu] = useState('500000000')
  const [vacationEpochs, setVacationEpochs] = useState(4)
  const [rotateHeirAddress, setRotateHeirAddress] = useState('')
  const [rotateKit, setRotateKit] = useState<{
    kit: HeirRecoveryKitV1
    commitHash32: Uint8Array
    confirmationCode: string
  } | null>(null)
  const [rotateConfirmCode, setRotateConfirmCode] = useState('')

  const effectivePassphrase = sessionPassphrase || passphraseInput
  const rpc = useMemo(() => new QKeepRpcClient(settings), [settings])

  const hasActiveVault =
    Boolean(vault?.found) &&
    (vault?.state === VaultState.ALIVE ||
      vault?.state === VaultState.NUDGING ||
      vault?.state === VaultState.CLAIMABLE)

  const deadlineEval = useMemo(
    () => evaluateVaultDeadline({ vault, currentEpoch }),
    [vault, currentEpoch],
  )

  const heirValid = useMemo(() => isValidQubicAddress(heirAddress), [heirAddress])
  const rotateHeirValid = useMemo(() => isValidQubicAddress(rotateHeirAddress), [rotateHeirAddress])

  function requirePassphrase(): string {
    const p = effectivePassphrase.trim()
    if (!p) {
      throw new Error('Enter your QKeep keystore passphrase to sign this transaction.')
    }
    onSessionPassphrase(p)
    return p
  }

  async function handleOneClickHeartbeat() {
    setError(null)
    setBusyAction('heartbeat')
    try {
      const passphrase = requirePassphrase()
      const res = await submitHeartbeatTx({ passphrase, rpc, settings })
      setLastTxBanner({
        label:
          vault?.state === VaultState.CLAIMABLE
            ? 'Emergency Veto Heartbeat Broadcast'
            : 'Feeless Heartbeat Broadcast',
        txId: res.receipt.txId,
      })
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Heartbeat failed')
    } finally {
      setBusyAction(null)
    }
  }

  function handleGenerateAndDownloadKit() {
    setError(null)
    if (!heirValid) {
      setError('Enter a valid 60-character uppercase Qubic beneficiary address (with valid checksum).')
      return
    }
    if (heirAddress.trim() === identity) {
      setError('Beneficiary address should differ from the principal vault address.')
      return
    }
    const salt32 = generateRandomSalt32()
    const built = buildHeirRecoveryKit({
      contractIndex: settings.contractIndex,
      networkLabel: settings.networkLabel,
      principalIdentity: identity,
      beneficiaryIdentity: heirAddress.trim(),
      salt32,
      graceEpochs,
      nudgeEpochs,
      challengeEpochs,
    })
    setPendingKit(built)
    setConfirmCodeInput(built.confirmationCode)
    downloadJsonFile(
      `QKeep_Heir_Recovery_Kit_${identity.slice(0, 8)}_${built.confirmationCode}.json`,
      built.kit,
    )
  }

  async function handleCreateVault() {
    setError(null)
    if (!pendingKit) {
      setError('Generate and download the Heir Recovery Kit JSON first.')
      return
    }
    if (confirmCodeInput.trim().toUpperCase() !== pendingKit.confirmationCode) {
      setError(`Enter confirmation code ${pendingKit.confirmationCode} from your downloaded kit.`)
      return
    }
    let depositQu: bigint
    try {
      depositQu = BigInt(depositInputQu.replace(/[,\s_]/g, ''))
    } catch {
      setError('Invalid Qu deposit amount.')
      return
    }
    if (depositQu < MIN_VAULT_DEPOSIT_QU) {
      setError(`Minimum vault deposit is ${formatQu(MIN_VAULT_DEPOSIT_QU)}.`)
      return
    }

    setBusyAction('createVault')
    try {
      const passphrase = requirePassphrase()
      const res = await submitCreateVaultTx({
        passphrase,
        rpc,
        settings,
        depositAmountQu: depositQu,
        beneficiaryCommitHash32: pendingKit.commitHash32,
        graceEpochs,
        nudgeEpochs,
        challengeEpochs,
        contacts: {
          principalTelegram,
          principalEmail,
          heirTelegram,
          heirEmail,
        },
      })
      setLastTxBanner({ label: 'createVault Broadcast', txId: res.receipt.txId })
      setPendingKit(null)
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'createVault transaction failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleDeposit() {
    setError(null)
    setBusyAction('deposit')
    try {
      const passphrase = requirePassphrase()
      const amount = BigInt(topUpQu.replace(/[,\s_]/g, ''))
      const res = await submitDepositTx({ passphrase, rpc, settings, depositAmountQu: amount })
      setLastTxBanner({ label: 'Deposit Broadcast', txId: res.receipt.txId })
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deposit failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleVacationMode() {
    setError(null)
    setBusyAction('extendGrace')
    try {
      const passphrase = requirePassphrase()
      const res = await submitExtendGraceTx({
        passphrase,
        rpc,
        settings,
        extraEpochs: vacationEpochs,
      })
      setLastTxBanner({ label: `Vacation Mode (+${vacationEpochs} ep) Broadcast`, txId: res.receipt.txId })
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vacation Mode failed')
    } finally {
      setBusyAction(null)
    }
  }

  function handleDownloadRotatedKit() {
    setError(null)
    if (!rotateHeirValid) {
      setError('Enter a valid 60-character uppercase Qubic address for the new heir.')
      return
    }
    const salt32 = generateRandomSalt32()
    const built = buildHeirRecoveryKit({
      contractIndex: settings.contractIndex,
      networkLabel: settings.networkLabel,
      principalIdentity: identity,
      beneficiaryIdentity: rotateHeirAddress.trim(),
      salt32,
      graceEpochs: vault?.graceEpochs ?? DEFAULT_GRACE_EPOCHS,
      nudgeEpochs: vault?.nudgeEpochs ?? DEFAULT_NUDGE_EPOCHS,
      challengeEpochs: vault?.challengeEpochs ?? DEFAULT_CHALLENGE_EPOCHS,
    })
    setRotateKit(built)
    setRotateConfirmCode(built.confirmationCode)
    downloadJsonFile(
      `QKeep_Rotated_Heir_Kit_${identity.slice(0, 8)}_${built.confirmationCode}.json`,
      built.kit,
    )
  }

  async function handleRotateHeirSubmit() {
    setError(null)
    if (!rotateKit) {
      setError('Download the new Heir Recovery Kit JSON first.')
      return
    }
    if (rotateConfirmCode.trim().toUpperCase() !== rotateKit.confirmationCode) {
      setError(`Confirmation code must match ${rotateKit.confirmationCode}.`)
      return
    }
    setBusyAction('updateBeneficiary')
    try {
      const passphrase = requirePassphrase()
      const res = await submitUpdateBeneficiaryTx({
        passphrase,
        rpc,
        settings,
        newBeneficiaryCommitHash32: rotateKit.commitHash32,
        updateContactBlobs: false,
      })
      setLastTxBanner({ label: 'updateBeneficiary Broadcast', txId: res.receipt.txId })
      setRotateKit(null)
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Beneficiary rotation failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleTriggerNudge() {
    setError(null)
    setBusyAction('triggerNudge')
    try {
      const passphrase = requirePassphrase()
      const res = await submitTriggerNudgeTx({
        passphrase,
        rpc,
        settings,
        principalIdentity: identity,
      })
      setLastTxBanner({ label: 'triggerNudge Broadcast', txId: res.receipt.txId })
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'triggerNudge failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleCancelVault() {
    setError(null)
    setBusyAction('cancelAndWithdraw')
    try {
      const passphrase = requirePassphrase()
      const res = await submitCancelAndWithdrawTx({ passphrase, rpc, settings })
      setLastTxBanner({ label: '100% Withdrawal Broadcast', txId: res.receipt.txId })
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel & withdraw failed')
    } finally {
      setBusyAction(null)
    }
  }

  // Ring visual calculation
  const totalWindowEpochs = Math.max(1, (vault?.graceEpochs ?? 4) + (vault?.extraGraceEpochs ?? 0))
  const progressRatio = hasActiveVault
    ? Math.max(0.06, Math.min(1, deadlineEval.remainingEpochsToGrace / totalWindowEpochs))
    : 0
  const ringCircumference = 2 * Math.PI * 46
  const strokeDashoffset = ringCircumference * (1 - progressRatio)

  const ringStrokeClass =
    deadlineEval.urgency === 'healthy'
      ? 'stroke-emerald-400'
      : deadlineEval.urgency === 'warning'
        ? 'stroke-amber-400'
        : deadlineEval.urgency === 'critical'
          ? 'stroke-rose-500'
          : 'stroke-slate-700'

  return (
    <div className="space-y-3 p-3.5 text-xs">
      {/* Wallet balance & chain clock bar */}
      <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Wallet Balance</div>
          <div className="font-mono text-xs font-semibold text-slate-100">
            {walletBalanceQu !== null ? formatQu(walletBalanceQu) : '—'}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[10px] uppercase tracking-wider text-slate-400">Chain Clock</div>
          <div className="font-mono text-[11px] text-slate-300">
            Ep <span className="text-emerald-400">{currentEpoch || '—'}</span> • Tick{' '}
            <span>{currentTick || '—'}</span>
          </div>
        </div>
      </div>

      {/* Signing Passphrase Bar (kept in memory only) */}
      {!sessionPassphrase && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-2.5 py-2">
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <input
            type="password"
            value={passphraseInput}
            onChange={(e) => setPassphraseInput(e.target.value)}
            placeholder="Keystore passphrase for local tx signing"
            className="flex-1 bg-transparent text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          {passphraseInput.length >= 8 && (
            <button
              type="button"
              onClick={() => onSessionPassphrase(passphraseInput)}
              className="rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-emerald-400 hover:bg-slate-700"
            >
              Ready
            </button>
          )}
        </div>
      )}

      {hasActiveVault && vault ? (
        <>
          {/* Emergency Veto Alert when CLAIMABLE */}
          {vault.state === VaultState.CLAIMABLE && (
            <div className="animate-pulse rounded-xl border border-rose-500 bg-rose-950/70 p-3 text-rose-100">
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <ShieldAlert className="h-4 w-4" />
                <span>CLAIM INITIATED — VETO BEFORE EPOCH {vault.claimFinalizeEpoch}</span>
              </div>
              <p className="mt-1 text-[11px] text-rose-200">
                Revealed Heir:{' '}
                <span className="break-all font-mono">
                  {vault.revealedBeneficiaryIdentity ?? 'Unknown'}
                </span>
              </p>
            </div>
          )}

          {/* Countdown Ring & Vault Summary Card */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-3.5">
            <div className="flex items-center gap-3.5">
              <div className="relative flex h-28 w-28 shrink-0 items-center justify-center">
                <svg className="h-28 w-28 -rotate-90" viewBox="0 0 108 108">
                  <circle
                    cx="54"
                    cy="54"
                    r="46"
                    fill="none"
                    strokeWidth="7"
                    className="stroke-slate-800"
                  />
                  <circle
                    cx="54"
                    cy="54"
                    r="46"
                    fill="none"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={strokeDashoffset}
                    className={`${ringStrokeClass} transition-all duration-500`}
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {VAULT_STATE_LABELS[vault.state]}
                  </span>
                  <span className="font-mono text-lg font-bold text-slate-100">
                    {deadlineEval.badgeText || `${deadlineEval.remainingDaysEstimate}d`}
                  </span>
                  <span className="text-[9px] text-slate-400">
                    Ep {vault.effectiveGraceDeadlineEpoch}
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-100">
                  {deadlineEval.headline}
                </div>
                <div className="text-[10px] leading-snug text-slate-400">{deadlineEval.subline}</div>
                <div className="rounded-lg bg-slate-950/90 px-2.5 py-1.5">
                  <div className="text-[9px] uppercase text-slate-500">Locked Vault Custody</div>
                  <div className="font-mono text-xs font-bold text-emerald-400">
                    {formatQu(vault.balanceQu)}
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
                  <span>Claim Open: Ep {vault.claimOpenEpoch}</span>
                  <span>Nudges: {vault.nudgeCount}/3</span>
                  <span>Nonce #{vault.vaultNonce.toString()}</span>
                </div>
              </div>
            </div>

            {vault.hasPendingBeneficiary && (
              <div className="mt-2.5 rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-300">
                Pending heir rotation activates at epoch {vault.pendingBeneficiaryActivationEpoch}{' '}
                ({vault.pendingBeneficiaryCommitHex.slice(0, 12)}…)
              </div>
            )}

            {/* ONE-CLICK FEELESS HEARTBEAT CTA */}
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleOneClickHeartbeat()}
              className={`mt-3 flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold text-white shadow-lg transition disabled:opacity-50 ${
                vault.state === VaultState.CLAIMABLE
                  ? 'bg-rose-600 shadow-rose-950/60 hover:bg-rose-500'
                  : 'bg-emerald-600 shadow-emerald-950/60 hover:bg-emerald-500'
              }`}
            >
              <HeartPulse className="h-4 w-4" />
              <span>
                {busyAction === 'heartbeat'
                  ? 'Signing & Broadcasting Feeless Tx...'
                  : vault.state === VaultState.CLAIMABLE
                    ? "I'M ALIVE — VETO CLAIM NOW (0 Qu)"
                    : "I'm Alive — Send Heartbeat (Feeless)"}
              </span>
            </button>
          </div>

          {/* Quick Vault Management Actions */}
          <div className="grid grid-cols-5 gap-1.5">
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'deposit' ? 'none' : 'deposit')}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'deposit'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Deposit</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'vacation' ? 'none' : 'vacation')}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'vacation'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Plane className="h-3.5 w-3.5" />
              <span>Vacation</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'rotate-heir' ? 'none' : 'rotate-heir')}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'rotate-heir'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <UserCheck className="h-3.5 w-3.5" />
              <span>Heir</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleTriggerNudge()}
              title="Invoke permissionless triggerNudge once grace epoch expires"
              className="flex flex-col items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-[10px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <BellRing className="h-3.5 w-3.5" />
              <span>Nudge</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'cancel' ? 'none' : 'cancel')}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'cancel'
                  ? 'border-rose-500 bg-rose-950/40 text-rose-300'
                  : 'border-slate-800 bg-slate-900/70 text-rose-300 hover:bg-slate-800'
              }`}
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Withdraw</span>
            </button>
          </div>

          {drawer === 'deposit' && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
              <div className="font-semibold text-slate-200">Add Qu to Vault (Also Resets Heartbeat)</div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={topUpQu}
                  onChange={(e) => setTopUpQu(e.target.value)}
                  placeholder="Amount in Qu"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDeposit()}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  Deposit
                </button>
              </div>
            </div>
          )}

          {drawer === 'vacation' && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
              <div className="font-semibold text-slate-200">
                Vacation Mode (`extendGrace`: 1–26 Extra Epochs)
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={26}
                  value={vacationEpochs}
                  onChange={(e) => setVacationEpochs(Number(e.target.value))}
                  className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
                <span className="flex-1 text-[11px] text-slate-400">
                  +{vacationEpochs * 7} days one-time grace extension
                </span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleVacationMode()}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  Extend
                </button>
              </div>
            </div>
          )}

          {drawer === 'rotate-heir' && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
              <div className="font-semibold text-slate-200">
                Rotate Beneficiary (Delayed Activation: +
                {Math.max(1, Math.floor(vault.graceEpochs / 2))} ep)
              </div>
              <input
                type="text"
                value={rotateHeirAddress}
                onChange={(e) => {
                  setRotateHeirAddress(e.target.value.toUpperCase())
                  setRotateKit(null)
                }}
                placeholder="New Heir 60-char Qubic Address"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
              />
              <button
                type="button"
                onClick={handleDownloadRotatedKit}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-slate-950 py-1.5 font-medium text-emerald-400 hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>1. Download New Heir Recovery Kit</span>
              </button>
              {rotateKit && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={rotateConfirmCode}
                    onChange={(e) => setRotateConfirmCode(e.target.value)}
                    placeholder="6-char kit code"
                    className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRotateHeirSubmit()}
                    className="flex-1 rounded-lg bg-emerald-600 py-1.5 font-semibold text-white hover:bg-emerald-500"
                  >
                    2. Schedule Heir Rotation
                  </button>
                </div>
              )}
            </div>
          )}

          {drawer === 'cancel' && (
            <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3">
              <div className="font-semibold text-rose-200">
                Cancel Vault & Withdraw 100% ({formatQu(vault.balanceQu)})
              </div>
              <p className="text-[11px] text-rose-300/90">
                Zero protocol fee while alive. Immediately refunds 100% of principal custody and
                marks vault VETOED / RESET.
              </p>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCancelVault()}
                className="w-full rounded-lg bg-rose-600 py-2 font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                Confirm Full Withdrawal
              </button>
            </div>
          )}
        </>
      ) : (
        /* CREATE VAULT WIZARD */
        <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-emerald-400">Create QKeep Vault</span>
            {vault?.found && (
              <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                Last: {VAULT_STATE_LABELS[vault.state]}
              </span>
            )}
          </div>

          <div>
            <div className="mb-1 flex justify-between text-[11px]">
              <span className="text-slate-300">Initial Deposit (Qu)</span>
              {protocolStats && (
                <span className="text-[10px] text-slate-400">
                  Cap: {formatQu(protocolStats.currentPerVaultCapQu)}
                </span>
              )}
            </div>
            <input
              type="text"
              value={depositInputQu}
              onChange={(e) => setDepositInputQu(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-slate-300">Heir Qubic Address (Hidden via K12 Commit)</span>
              {heirAddress && (
                <span
                  className={`text-[10px] font-medium ${
                    heirValid ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {heirValid ? 'Valid Checksum' : 'Invalid Address'}
                </span>
              )}
            </div>
            <input
              type="text"
              value={heirAddress}
              onChange={(e) => {
                setHeirAddress(e.target.value.toUpperCase())
                setPendingKit(null)
              }}
              placeholder="60-char uppercase Qubic ID (A-Z)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Timers */}
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[10px] text-slate-400">Grace (2-52 ep)</label>
              <input
                type="number"
                min={2}
                max={52}
                value={graceEpochs}
                onChange={(e) => {
                  setGraceEpochs(Number(e.target.value))
                  setPendingKit(null)
                }}
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400">Nudge (1-12 ep)</label>
              <input
                type="number"
                min={1}
                max={12}
                value={nudgeEpochs}
                onChange={(e) => {
                  setNudgeEpochs(Number(e.target.value))
                  setPendingKit(null)
                }}
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400">Challenge (1-12)</label>
              <input
                type="number"
                min={1}
                max={12}
                value={challengeEpochs}
                onChange={(e) => {
                  setChallengeEpochs(Number(e.target.value))
                  setPendingKit(null)
                }}
                className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            Total silence before heir payout: ~{(graceEpochs + nudgeEpochs + challengeEpochs) * 7}{' '}
            days ({graceEpochs + nudgeEpochs + challengeEpochs} epochs) • 0 Qu fee while alive.
          </div>

          {/* Optional OC encrypted contact drawer */}
          <button
            type="button"
            onClick={() => setShowContacts(!showContacts)}
            className="text-left text-[11px] font-medium text-emerald-400 hover:underline"
          >
            {showContacts ? '▾ Hide' : '▸ Optional:'} Encrypted OC Nudge Contacts (Telegram / Email)
          </button>

          {showContacts && (
            <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 p-2">
              <input
                type="text"
                value={principalTelegram}
                onChange={(e) => setPrincipalTelegram(e.target.value)}
                placeholder="Your Telegram @/chatId"
                className="rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px]"
              />
              <input
                type="email"
                value={principalEmail}
                onChange={(e) => setPrincipalEmail(e.target.value)}
                placeholder="Your Email"
                className="rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px]"
              />
              <input
                type="text"
                value={heirTelegram}
                onChange={(e) => setHeirTelegram(e.target.value)}
                placeholder="Heir Telegram"
                className="rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px]"
              />
              <input
                type="email"
                value={heirEmail}
                onChange={(e) => setHeirEmail(e.target.value)}
                placeholder="Heir Email"
                className="rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px]"
              />
              <div className="col-span-2 text-[10px] text-slate-500">
                {settings.primaryRelayerPubKeyHex
                  ? 'Sealed locally via libsodium crypto_box_seal before tx build.'
                  : 'Configure a Relayer X25519 public key in Settings to seal contact ciphertext on-chain.'}
              </div>
            </div>
          )}

          {/* Mandatory Heir Recovery Kit Gate */}
          <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-slate-950/80 p-2.5">
            <button
              type="button"
              onClick={handleGenerateAndDownloadKit}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-800 py-2 font-semibold text-emerald-400 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              <span>1. Generate & Download Heir_Recovery_Kit.json</span>
            </button>

            {pendingKit && (
              <div className="space-y-1.5 text-[10px]">
                <div className="text-slate-400">
                  K12 Commitment ({pendingKit.kit.domainTag}):{' '}
                  <span className="break-all font-mono text-emerald-300">
                    {pendingKit.kit.commitHashHex}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-300">Kit Code:</span>
                  <input
                    type="text"
                    value={confirmCodeInput}
                    onChange={(e) => setConfirmCodeInput(e.target.value)}
                    className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-xs text-emerald-300"
                  />
                  <span className="text-slate-500">(matches last 6 hex chars)</span>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={!pendingKit || busyAction !== null}
            onClick={() => void handleCreateVault()}
            className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 disabled:opacity-40"
          >
            {busyAction === 'createVault'
              ? 'Signing & Broadcasting createVault...'
              : '2. Sign & Create QKeep Vault'}
          </button>
        </div>
      )}

      {/* Last broadcast receipt */}
      {lastTxBanner && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-[10px] text-emerald-200">
          <div className="flex items-center justify-between font-semibold text-emerald-300">
            <span>{lastTxBanner.label}</span>
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="flex items-center gap-1 text-emerald-400 hover:underline"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Poll State</span>
            </button>
          </div>
          <div className="mt-0.5 break-all font-mono text-slate-300">txId: {lastTxBanner.txId}</div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 p-2.5 text-[11px] text-rose-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
