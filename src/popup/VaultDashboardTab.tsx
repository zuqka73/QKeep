import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Circle,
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
import { useEffect, useMemo, useState } from 'react'
import { unlockAndCacheSessionSeed } from '../lib/keystore/vault-keystore'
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
import {
  loadLocalVaultUxMeta,
  saveLocalVaultUxMeta,
  type BuiltHeirWizardKit,
} from '../lib/qkeep/heir-wizard'
import { rebuildKitFromChainCommitment } from '../lib/qkeep/recovery-kit'
import {
  computeSetupChecklistState,
  formatEpochWithDate,
  type SetupStepId,
} from '../lib/qkeep/setup-checklist'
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
import { FundWizard } from './FundWizard'
import { downloadJsonFile, HeirWizard } from './HeirWizard'

interface VaultDashboardTabProps {
  identity: string
  walletBalanceQu: bigint | null
  currentEpoch: number
  currentTick: number
  vault: DecodedVaultView | null
  protocolStats: DecodedProtocolStats | null
  settings: QKeepNetworkSettings
  sessionPassphrase: string
  sessionUnlocked: boolean
  onSessionPassphrase: (pass: string) => void
  onSessionUnlocked: (unlocked: boolean) => void
  onWalletBalanceUpdated: (balanceQu: bigint) => void
  onRefresh: () => Promise<void>
}

type ActiveManageDrawer = 'none' | 'deposit' | 'vacation' | 'rotate-heir' | 'cancel'

export function VaultDashboardTab({
  identity,
  walletBalanceQu,
  currentEpoch,
  currentTick,
  vault,
  protocolStats,
  settings,
  sessionPassphrase,
  sessionUnlocked,
  onSessionPassphrase,
  onSessionUnlocked,
  onWalletBalanceUpdated,
  onRefresh,
}: VaultDashboardTabProps) {
  const [passphraseInput, setPassphraseInput] = useState(sessionPassphrase)
  const [unlocking, setUnlocking] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [lastTxBanner, setLastTxBanner] = useState<{ label: string; txId: string } | null>(null)
  const [infoNotice, setInfoNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<ActiveManageDrawer>('none')

  // First-run checklist focus ('fund' vs 'lock')
  const [focusedSetupPanel, setFocusedSetupPanel] = useState<'auto' | 'fund' | 'lock'>('auto')

  // Local non-secret UX metadata (last heir public address for chain re-download)
  const [savedHeirAddress, setSavedHeirAddress] = useState('')
  const [redownloadHeirAddress, setRedownloadHeirAddress] = useState('')

  // Create vault form state
  const [depositInputQu, setDepositInputQu] = useState('1000000000')
  const [graceEpochs, setGraceEpochs] = useState(DEFAULT_GRACE_EPOCHS)
  const [nudgeEpochs, setNudgeEpochs] = useState(DEFAULT_NUDGE_EPOCHS)
  const [challengeEpochs, setChallengeEpochs] = useState(DEFAULT_CHALLENGE_EPOCHS)
  const [principalTelegram, setPrincipalTelegram] = useState('')
  const [principalEmail, setPrincipalEmail] = useState('')
  const [heirTelegram, setHeirTelegram] = useState('')
  const [heirEmail, setHeirEmail] = useState('')
  const [showContacts, setShowContacts] = useState(false)

  const [pendingKit, setPendingKit] = useState<BuiltHeirWizardKit | null>(null)
  const [confirmCodeInput, setConfirmCodeInput] = useState('')

  // Manage drawer inputs
  const [topUpQu, setTopUpQu] = useState('500000000')
  const [vacationEpochs, setVacationEpochs] = useState(4)
  const [rotateKit, setRotateKit] = useState<BuiltHeirWizardKit | null>(null)
  const [rotateConfirmCode, setRotateConfirmCode] = useState('')

  const effectivePassphrase = sessionPassphrase || passphraseInput
  const rpc = useMemo(() => new QKeepRpcClient(settings), [settings])

  useEffect(() => {
    let active = true
    void loadLocalVaultUxMeta(identity).then((meta) => {
      if (active && meta.lastHeirAddress) {
        setSavedHeirAddress(meta.lastHeirAddress)
        setRedownloadHeirAddress(meta.lastHeirAddress)
      }
    })
    return () => {
      active = false
    }
  }, [identity])

  const hasActiveVault =
    Boolean(vault?.found) &&
    (vault?.state === VaultState.ALIVE ||
      vault?.state === VaultState.NUDGING ||
      vault?.state === VaultState.CLAIMABLE)

  const kitDownloadedAndConfirmed =
    Boolean(pendingKit) &&
    confirmCodeInput.trim().toUpperCase() === pendingKit?.confirmationCode

  const checklist = useMemo(
    () =>
      computeSetupChecklistState({
        hasKeystore: true,
        walletBalanceQu,
        hasActiveVault,
        kitDownloadedAndConfirmed,
      }),
    [walletBalanceQu, hasActiveVault, kitDownloadedAndConfirmed],
  )

  const activeSetupPanel: 'fund' | 'lock' =
    focusedSetupPanel === 'auto'
      ? checklist.currentStepId === 'fund'
        ? 'fund'
        : 'lock'
      : focusedSetupPanel

  const deadlineEval = useMemo(
    () => evaluateVaultDeadline({ vault, currentEpoch }),
    [vault, currentEpoch],
  )

  /**
   * Checks session unlock cache first; if already unlocked in `chrome.storage.session`,
   * returns `undefined` so `withUnlockedSeedOrSession` signs without re-prompting.
   * Otherwise requires the typed passphrase and lets the tx layer unlock & cache it.
   */
  function requirePassphrase(): string | undefined {
    if (sessionUnlocked) {
      return undefined
    }
    const p = effectivePassphrase.trim()
    if (!p) {
      throw new Error('Enter your QKeep keystore passphrase to unlock and sign this transaction.')
    }
    onSessionPassphrase(p)
    return p
  }

  async function handleUnlockSession() {
    setError(null)
    const p = passphraseInput.trim()
    if (!p) {
      setError('Enter your keystore passphrase to unlock this session.')
      return
    }
    setUnlocking(true)
    try {
      await unlockAndCacheSessionSeed(p)
      onSessionPassphrase(p)
      onSessionUnlocked(true)
      setPassphraseInput('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unlock failed')
    } finally {
      setUnlocking(false)
    }
  }

  async function handleOneClickHeartbeat() {
    setError(null)
    setInfoNotice(null)
    setBusyAction('heartbeat')
    try {
      const passphrase = requirePassphrase()
      const res = await submitHeartbeatTx({ passphrase, rpc, settings })
      onSessionUnlocked(true)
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

  async function handleCreateVault() {
    setError(null)
    setInfoNotice(null)
    if (!pendingKit) {
      setError('Download the Heir Recovery Kit JSON first.')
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
        salt32: pendingKit.salt32,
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
      onSessionUnlocked(true)
      await saveLocalVaultUxMeta(identity, {
        lastHeirAddress: pendingKit.beneficiaryIdentity,
        heirKitConfirmedAt: new Date().toISOString(),
        lastKitConfirmationCode: pendingKit.confirmationCode,
      })
      setSavedHeirAddress(pendingKit.beneficiaryIdentity)
      setRedownloadHeirAddress(pendingKit.beneficiaryIdentity)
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
    setInfoNotice(null)
    setBusyAction('deposit')
    try {
      const passphrase = requirePassphrase()
      const amount = BigInt(topUpQu.replace(/[,\s_]/g, ''))
      const res = await submitDepositTx({ passphrase, rpc, settings, depositAmountQu: amount })
      onSessionUnlocked(true)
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
    setInfoNotice(null)
    setBusyAction('extendGrace')
    try {
      const passphrase = requirePassphrase()
      const res = await submitExtendGraceTx({
        passphrase,
        rpc,
        settings,
        extraEpochs: vacationEpochs,
      })
      onSessionUnlocked(true)
      setLastTxBanner({
        label: `Countdown Paused (+${vacationEpochs} ep / +${vacationEpochs * 7}d)`,
        txId: res.receipt.txId,
      })
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pause countdown (extendGrace) failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRedownloadHeirKit() {
    setError(null)
    setInfoNotice(null)
    setBusyAction('redownloadKit')
    try {
      const commitment = await rpc.getHeirCommitment(identity)
      const knownBeneficiary =
        redownloadHeirAddress.trim() ||
        savedHeirAddress.trim() ||
        commitment.revealedBeneficiaryIdentity ||
        undefined

      const rebuilt = rebuildKitFromChainCommitment({
        commitment,
        contractIndex: settings.contractIndex,
        networkLabel: settings.networkLabel,
        principalIdentity: identity,
        beneficiaryIdentity: knownBeneficiary,
      })
      downloadJsonFile(
        `QKeep_Heir_Recovery_Kit_Chain_${identity.slice(0, 8)}_${rebuilt.confirmationCode}.json`,
        rebuilt.kit,
      )
      setInfoNotice(
        rebuilt.commitMatches === true
          ? `Rebuilt heir kit (${rebuilt.confirmationCode}) from on-chain salt — K12 commit verified.`
          : rebuilt.kit.beneficiaryIdentity
            ? `Rebuilt heir kit (${rebuilt.confirmationCode}) from on-chain salt. Double-check the heir address matches your commitment.`
            : `Rebuilt heir kit (${rebuilt.confirmationCode}) from on-chain salt. Add your heir's address before claiming.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to re-download heir kit from chain')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleRotateHeirSubmit() {
    setError(null)
    setInfoNotice(null)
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
        newSalt32: rotateKit.salt32,
        updateContactBlobs: false,
      })
      onSessionUnlocked(true)
      await saveLocalVaultUxMeta(identity, {
        lastHeirAddress: rotateKit.beneficiaryIdentity,
        heirKitConfirmedAt: new Date().toISOString(),
        lastKitConfirmationCode: rotateKit.confirmationCode,
      })
      setSavedHeirAddress(rotateKit.beneficiaryIdentity)
      setRedownloadHeirAddress(rotateKit.beneficiaryIdentity)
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
    setInfoNotice(null)
    setBusyAction('triggerNudge')
    try {
      const passphrase = requirePassphrase()
      const res = await submitTriggerNudgeTx({
        passphrase,
        rpc,
        settings,
        principalIdentity: identity,
      })
      onSessionUnlocked(true)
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
    setInfoNotice(null)
    setBusyAction('cancelAndWithdraw')
    try {
      const passphrase = requirePassphrase()
      const res = await submitCancelAndWithdrawTx({ passphrase, rpc, settings })
      onSessionUnlocked(true)
      setLastTxBanner({ label: '100% Withdrawal Broadcast', txId: res.receipt.txId })
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel & withdraw failed')
    } finally {
      setBusyAction(null)
    }
  }

  function handleSelectChecklistStep(stepId: SetupStepId) {
    if (stepId === 'fund') {
      setFocusedSetupPanel('fund')
    } else if (stepId === 'lock' || stepId === 'kit') {
      setFocusedSetupPanel('lock')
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

      {/* Session Passphrase Unlock Bar (only shown when session cache is locked) */}
      {!sessionUnlocked && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-2.5 py-2">
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <input
            type="password"
            value={passphraseInput}
            onChange={(e) => setPassphraseInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleUnlockSession()
            }}
            placeholder="Passphrase to unlock session (cached in RAM)"
            className="flex-1 bg-transparent text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={unlocking || passphraseInput.length < 1}
            onClick={() => void handleUnlockSession()}
            className="rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-emerald-400 hover:bg-slate-700 disabled:opacity-40"
          >
            {unlocking ? '...' : 'Unlock'}
          </button>
        </div>
      )}

      {hasActiveVault && vault ? (
        <>
          {/* Collapsed Setup Complete Summary */}
          <div className="flex items-center justify-between rounded-lg border border-emerald-500/20 bg-emerald-950/25 px-2.5 py-1.5 text-[10px] text-emerald-300">
            <span className="flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>Setup complete — reminders on</span>
            </span>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRedownloadHeirKit()}
              title="Works even if the original kit file is lost — your recovery salt lives on-chain (v0.2)."
              className="flex items-center gap-1 rounded bg-slate-900/80 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              <span>{busyAction === 'redownloadKit' ? 'Rebuilding...' : 'Re-download heir kit'}</span>
            </button>
          </div>

          {/* Emergency Veto Alert when CLAIMABLE */}
          {vault.state === VaultState.CLAIMABLE && (
            <div className="animate-pulse rounded-xl border border-rose-500 bg-rose-950/70 p-3 text-rose-100">
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <ShieldAlert className="h-4 w-4" />
                <span>
                  CLAIM INITIATED — VETO BEFORE{' '}
                  {formatEpochWithDate(vault.claimFinalizeEpoch, currentEpoch)}
                </span>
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
                    {formatEpochWithDate(vault.effectiveGraceDeadlineEpoch, currentEpoch)}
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
                  <span>
                    Claim Open: {formatEpochWithDate(vault.claimOpenEpoch, currentEpoch)}
                  </span>
                  <span
                    title={`Warning lights ${vault.nudgeCount}/3 — automatic check-in reminders sent after grace deadline`}
                    className="cursor-help underline decoration-dotted underline-offset-2"
                  >
                    Nudges: {vault.nudgeCount}/3
                  </span>
                  <span>Nonce #{vault.vaultNonce.toString()}</span>
                </div>
              </div>
            </div>

            {vault.hasPendingBeneficiary && (
              <div className="mt-2.5 rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-300">
                Pending heir rotation activates at{' '}
                {formatEpochWithDate(vault.pendingBeneficiaryActivationEpoch, currentEpoch)} (
                {vault.pendingBeneficiaryCommitHex.slice(0, 12)}…)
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
              title="Going away? Pause the countdown (extendGrace)"
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'vacation'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-300'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Plane className="h-3.5 w-3.5" />
              <span>Pause</span>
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
              title={`Warning lights ${vault.nudgeCount}/3 — invoke permissionless triggerNudge once grace epoch expires`}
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
            <FundWizard
              identity={identity}
              walletBalanceQu={walletBalanceQu}
              settings={settings}
              mode="topup"
              depositAmountText={topUpQu}
              onDepositAmountChange={setTopUpQu}
              onBalancePolled={onWalletBalanceUpdated}
              onPrimaryAction={handleDeposit}
              busy={busyAction !== null}
            />
          )}

          {drawer === 'vacation' && (
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
              <div className="font-semibold text-slate-200">
                Going away? Pause the countdown{' '}
                <span className="font-mono text-[10px] font-normal text-slate-400">
                  (extendGrace: 1–26 ep)
                </span>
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
                  Pause
                </button>
              </div>
            </div>
          )}

          {drawer === 'rotate-heir' && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-3">
              {/* Re-download lost kit from on-chain salt */}
              <div className="space-y-1.5 rounded-lg border border-emerald-500/25 bg-slate-950/70 p-2.5">
                <div className="font-semibold text-emerald-300">Lost Your Original Heir Kit?</div>
                <p className="text-[10px] text-slate-400">
                  Your recovery salt is stored on-chain (v0.2), so you can rebuild the kit JSON
                  anytime.
                </p>
                <input
                  type="text"
                  value={redownloadHeirAddress}
                  onChange={(e) => setRedownloadHeirAddress(e.target.value.toUpperCase())}
                  placeholder="Optional: heir 60-char address (to embed & verify commit)"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-100"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRedownloadHeirKit()}
                  title="Works even if the original kit file is lost — your recovery salt lives on-chain (v0.2)."
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-slate-900 py-1.5 font-medium text-emerald-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {busyAction === 'redownloadKit'
                      ? 'Querying On-Chain Salt...'
                      : 'Re-download heir kit'}
                  </span>
                </button>
              </div>

              {/* Rotate beneficiary */}
              <div className="space-y-2 border-t border-slate-800 pt-2.5">
                <div className="font-semibold text-slate-200">
                  Rotate Beneficiary (Delayed Activation: +
                  {Math.max(1, Math.floor(vault.graceEpochs / 2))} ep)
                </div>

                <HeirWizard
                  principalIdentity={identity}
                  contractIndex={settings.contractIndex}
                  networkLabel={settings.networkLabel}
                  graceEpochs={vault.graceEpochs}
                  nudgeEpochs={vault.nudgeEpochs}
                  challengeEpochs={vault.challengeEpochs}
                  downloadPrefix="QKeep_Rotated_Heir_Kit"
                  kit={rotateKit}
                  confirmCodeInput={rotateConfirmCode}
                  onConfirmCodeChange={setRotateConfirmCode}
                  onKitBuilt={setRotateKit}
                  onKitCleared={() => setRotateKit(null)}
                  onError={setError}
                />

                {rotateKit && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRotateHeirSubmit()}
                    className="w-full rounded-lg bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {busyAction === 'updateBeneficiary'
                      ? 'Signing & Scheduling Rotation...'
                      : '2. Schedule Heir Rotation'}
                  </button>
                )}
              </div>
            </div>
          )}

          {drawer === 'cancel' && (
            <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-950/30 p-3">
              <div className="font-semibold text-rose-200">
                Cancel Vault &amp; Withdraw 100% ({formatQu(vault.balanceQu)})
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
        /* FIRST-RUN SETUP CHECKLIST + GUIDED FLOW */
        <div className="space-y-3">
          {/* 5-step Setup Checklist */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-400">
                Vault Setup Checklist ({checklist.completedCount}/{checklist.totalSteps})
              </span>
              {vault?.found && (
                <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  Last: {VAULT_STATE_LABELS[vault.state]}
                </span>
              )}
            </div>

            <ol className="space-y-1.5">
              {checklist.steps.map((step) => {
                const interactive = step.id === 'fund' || step.id === 'lock' || step.id === 'kit'
                const isSelected =
                  (step.id === 'fund' && activeSetupPanel === 'fund') ||
                  ((step.id === 'lock' || step.id === 'kit') && activeSetupPanel === 'lock')
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      disabled={!interactive}
                      onClick={() => handleSelectChecklistStep(step.id)}
                      className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${
                        isSelected
                          ? 'border-emerald-500/60 bg-emerald-950/30'
                          : 'border-slate-800/80 bg-slate-950/50 hover:border-slate-700'
                      } disabled:cursor-default`}
                    >
                      {step.status === 'done' ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : step.status === 'current' ? (
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 font-mono text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-500">
                          {step.number}
                        </span>
                      ) : (
                        <Circle className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[11px] font-medium ${
                            step.status === 'done'
                              ? 'text-emerald-300'
                              : step.status === 'current'
                                ? 'text-white'
                                : 'text-slate-400'
                          }`}
                        >
                          {step.number}. {step.title}
                        </div>
                        <div className="truncate text-[10px] text-slate-500">{step.subtitle}</div>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ol>
          </div>

          {/* Step ② Panel: Fund Wizard */}
          {activeSetupPanel === 'fund' ? (
            <FundWizard
              identity={identity}
              walletBalanceQu={walletBalanceQu}
              settings={settings}
              mode="prefund"
              depositAmountText={depositInputQu}
              onDepositAmountChange={setDepositInputQu}
              onBalancePolled={onWalletBalanceUpdated}
              onPrimaryAction={() => setFocusedSetupPanel('lock')}
            />
          ) : (
            /* Steps ③ & ④ Panel: Lock Deposit + Heir Wizard */
            <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-emerald-400">
                  Lock Deposit &amp; Create QKeep Vault
                </span>
                <button
                  type="button"
                  onClick={() => setFocusedSetupPanel('fund')}
                  className="text-[10px] text-emerald-400 hover:underline"
                >
                  Show Deposit QR
                </button>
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
                Total silence before heir payout: ~
                {(graceEpochs + nudgeEpochs + challengeEpochs) * 7} days (
                {graceEpochs + nudgeEpochs + challengeEpochs} epochs) • 0 Qu fee while alive.
              </div>

              {/* 3-Path Heir Wizard + Kit Download Gate */}
              <HeirWizard
                principalIdentity={identity}
                contractIndex={settings.contractIndex}
                networkLabel={settings.networkLabel}
                graceEpochs={graceEpochs}
                nudgeEpochs={nudgeEpochs}
                challengeEpochs={challengeEpochs}
                kit={pendingKit}
                confirmCodeInput={confirmCodeInput}
                onConfirmCodeChange={setConfirmCodeInput}
                onKitBuilt={setPendingKit}
                onKitCleared={() => setPendingKit(null)}
                onError={setError}
              />

              {/* Optional OC encrypted contact drawer */}
              <button
                type="button"
                onClick={() => setShowContacts(!showContacts)}
                className="text-left text-[11px] font-medium text-emerald-400 hover:underline"
              >
                {showContacts ? '▾ Hide' : '▸ Optional:'} Encrypted OC Nudge Contacts (Telegram /
                Email)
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
        </div>
      )}

      {/* Info notice (e.g. kit rebuild confirmation) */}
      {infoNotice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-[11px] text-emerald-200">
          {infoNotice}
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
