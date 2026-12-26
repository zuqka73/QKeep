import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Circle,
  Download,
  ExternalLink,
  HeartPulse,
  Lock,
  Plane,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isValidQubicAddress } from '../lib/crypto/qubic-keys'
import { hexToBytes } from '../lib/encoding'
import {
  unlockAndCacheSessionSeed,
  withUnlockedSeedOrSession,
} from '../lib/keystore/vault-keystore'
import { evaluateVaultDeadline, formatEstimatedUtcDate } from '../lib/monitor/deadline'
import { type DecodedProtocolStats } from '../lib/qkeep/codec'
import {
  DEFAULT_CHALLENGE_EPOCHS,
  DEFAULT_GRACE_EPOCHS,
  DEFAULT_NUDGE_EPOCHS,
  formatEpochsAsDuration,
  formatQu,
  HOURS_PER_EPOCH,
  MIN_VAULT_DEPOSIT_QU,
  VAULT_STATE_LABELS,
  VaultState,
} from '../lib/qkeep/constants'
import { TIMER_UNITS, UNIT_TO_EPOCHS, clampEpochs, epochsToUnitValue, unitBoundaryLabel, type TimerUnit } from '../lib/qkeep/timer-units'


import {
  loadLocalVaultUxMeta,
  saveLocalVaultUxMeta,
  type BuiltHeirWizardKit,
} from '../lib/qkeep/heir-wizard'
import { computeKitCheckTag4 } from '../lib/qkeep/offchain-anchor'
import {
  buildOffchainClaimMaterial,
  rebuildOffchainKitFromLocalRecovery,
  saveEncryptedLocalKitRecovery,
} from '../lib/qkeep/offchain-heir'
import { computeIntraEpochRemainingHours } from '../lib/qkeep/offchain-state'
import { type VaultViewSnapshot } from '../lib/qkeep/vault-provider'
import {
  submitOffchainCancelWithdrawTx,
  submitOffchainExtendGraceTx,
  submitOffchainHeartbeatTx,
  submitOffchainUpdateBeneficiaryTx,
} from '../lib/qkeep/offchain-transactions'
import { type VaultView } from '../lib/qkeep/offchain-types'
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
  submitHeirFundingTx,
  submitTriggerNudgeTx,
  submitUpdateBeneficiaryTx,
} from '../lib/qkeep/transactions'
import {
  QKeepRpcClient,
  resolveVaultMode,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'
import { FundWizard } from './FundWizard'
import { downloadJsonFile, HeirWizard } from './HeirWizard'

interface VaultDashboardTabProps {
  identity: string
  walletBalanceQu: bigint | null
  currentEpoch: number
  currentTick: number
  currentEpochInitialTick?: number
  epochIntervals?: VaultViewSnapshot['intervals']
  vault: VaultView | null
  protocolStats: DecodedProtocolStats | null
  settings: QKeepNetworkSettings
  sessionPassphrase: string
  sessionUnlocked: boolean
  onSessionPassphrase: (pass: string) => void
  onSessionUnlocked: (unlocked: boolean) => void
  onWalletBalanceUpdated: (balanceQu: bigint) => void
  onRefresh: (forceFullRescan?: boolean) => Promise<void>
}

type ActiveManageDrawer = 'none' | 'deposit' | 'vacation' | 'rotate-heir' | 'cancel'

export function VaultDashboardTab({
  identity,
  walletBalanceQu,
  currentEpoch,
  currentTick,
  currentEpochInitialTick,
  epochIntervals,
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
  const [heirFundingAmount, setHeirFundingAmount] = useState('10')
  const [lastTxBanner, setLastTxBanner] = useState<{ label: string; txId: string } | null>(null)
  const [infoNotice, setInfoNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<ActiveManageDrawer>('none')

  const [focusedSetupPanel, setFocusedSetupPanel] = useState<'auto' | 'fund' | 'lock'>('auto')

  const [savedHeirAddress, setSavedHeirAddress] = useState('')
  const [redownloadHeirAddress, setRedownloadHeirAddress] = useState('')
  const [redownloadKitPassphrase, setRedownloadKitPassphrase] = useState('')

  // Create vault form state
  const [depositInputQu, setDepositInputQu] = useState('1000000000')
  const [graceEpochs, setGraceEpochs] = useState(DEFAULT_GRACE_EPOCHS)
  const [nudgeEpochs, setNudgeEpochs] = useState(DEFAULT_NUDGE_EPOCHS)
  const [challengeEpochs, setChallengeEpochs] = useState(DEFAULT_CHALLENGE_EPOCHS)
  const [timerUnits, setTimerUnits] = useState<Record<'grace' | 'nudge' | 'challenge', TimerUnit>>({
    grace: 'day',
    nudge: 'day',
    challenge: 'day',
  })
  // free-text draft per timer so typing multi-digit values isn't clobbered by
  // the clamp-on-every-keystroke derived value; committed on blur
  const [timerDrafts, setTimerDrafts] = useState<Record<'grace' | 'nudge' | 'challenge', string | null>>({
    grace: null,
    nudge: null,
    challenge: null,
  })
  const fundHeirInFlight = useRef(false)
  const pendingHeirFundingQuRef = useRef(0)
  const heirFundingBaselineRef = useRef<bigint | null>(null)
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
  const [vacationDraft, setVacationDraft] = useState<string | null>(null)
  const [rotateKit, setRotateKit] = useState<BuiltHeirWizardKit | null>(null)
  const [rotateConfirmCode, setRotateConfirmCode] = useState('')
  const [sweepDestAddress, setSweepDestAddress] = useState('')

  const effectivePassphrase = sessionPassphrase || passphraseInput
  const rpc = useMemo(() => new QKeepRpcClient(settings), [settings])
  const vaultMode = resolveVaultMode(settings)
  const isOffchain = vaultMode === 'offchain'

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
        mode: vaultMode,
        hasKeystore: true,
        walletBalanceQu,
        hasActiveVault,
        kitDownloadedAndConfirmed,
      }),
    [vaultMode, walletBalanceQu, hasActiveVault, kitDownloadedAndConfirmed],
  )

  const activeSetupPanel: 'fund' | 'lock' =
    focusedSetupPanel === 'auto'
      ? checklist.currentStepId === 'fund'
        ? 'fund'
        : 'lock'
      : focusedSetupPanel

  const remainingHoursOverride = useMemo(() => {
    if (!isOffchain || !vault?.found || vault.state !== VaultState.ALIVE) return undefined
    return computeIntraEpochRemainingHours({
      effectiveGraceDeadlineEpoch: vault.effectiveGraceDeadlineEpoch,
      currentEpoch,
      currentTick,
      currentEpochInitialTick,
      intervals: epochIntervals,
    })
  }, [isOffchain, vault, currentEpoch, currentTick, currentEpochInitialTick, epochIntervals])

  const deadlineEval = useMemo(
    () =>
      evaluateVaultDeadline({
        vault,
        currentEpoch,
        ...(remainingHoursOverride !== undefined ? { remainingHoursOverride } : {}),
      }),
    [vault, currentEpoch, remainingHoursOverride],
  )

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

  function resolveCurrentKitCheckTag4(): Uint8Array {
    if (vault?.provenance.mode === 'offchain' && vault.provenance.kitCheckTagHex) {
      const parsed = hexToBytes(vault.provenance.kitCheckTagHex)
      if (parsed.byteLength === 4) return parsed
    }
    return new Uint8Array(4)
  }

  async function handleBuildOffchainClaimMaterial(params: {
    commitHash32: Uint8Array
    salt32: Uint8Array
    kitPassphrase?: string
  }) {
    const passphrase = requirePassphrase()
    const claim = await withUnlockedSeedOrSession(passphrase, (vaultSeedInput) =>
      buildOffchainClaimMaterial({
        vaultSeedInput,
        commitHash32: params.commitHash32,
        salt32: params.salt32,
        kitPassphrase: params.kitPassphrase,
      }),
    )
    onSessionUnlocked(true)
    return claim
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
      const res =
        isOffchain && vault?.found
          ? await submitOffchainHeartbeatTx({
              passphrase,
              rpc,
              settings,
              beneficiaryCommitHash32: vault.activeBeneficiaryCommitHash32,
              kitCheckTag4: resolveCurrentKitCheckTag4(),
              vaultNonce: vault.vaultNonce,
              graceEpochs: vault.graceEpochs,
              nudgeEpochs: vault.nudgeEpochs,
              challengeEpochs: vault.challengeEpochs,
              hasKitPassphrase:
                vault.provenance.mode === 'offchain'
                  ? vault.provenance.hasKitPassphraseHint
                  : false,
            })
          : await submitHeartbeatTx({ passphrase, rpc, settings })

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

  async function handleFundHeir() {
    if (!pendingKit || fundHeirInFlight.current) return
    let amount: bigint
    try {
      amount = BigInt(heirFundingAmount.replace(/[,\s_]/g, '') || '0')
    } catch {
      setError('Invalid funding amount.')
      return
    }
    if (amount <= 0n) {
      setError('Funding amount must be > 0 Qu.')
      return
    }
    if (walletBalanceQu === null) {
      setError('Balance not loaded yet — refresh before funding the heir.')
      return
    }
    // Reconcile unsettled heir funding against the live balance: Qubic inclusion lags
    // ~10 ticks, so a second click before settlement would otherwise double-send.
    if (pendingHeirFundingQuRef.current > 0 && heirFundingBaselineRef.current !== null) {
      const baseline = heirFundingBaselineRef.current
      const expectedAfter = baseline - BigInt(pendingHeirFundingQuRef.current)
      if (walletBalanceQu <= expectedAfter || walletBalanceQu > baseline) {
        pendingHeirFundingQuRef.current = 0
        heirFundingBaselineRef.current = null
      }
    }
    const pendingQu = BigInt(pendingHeirFundingQuRef.current)
    if (amount > walletBalanceQu) {
      setError(`Amount exceeds available balance (${formatQu(walletBalanceQu)}).`)
      return
    }
    if (amount + pendingQu >= walletBalanceQu) {
      setError(
        pendingQu > 0n
          ? `Amount exceeds available balance after pending heir funding (${formatQu(walletBalanceQu - pendingQu)} Qu settleable).`
          : 'Leave at least 1 Qu in the vault — the 0-Qu anchor needs a non-zero balance to be included on-chain.',
      )
      return
    }
    fundHeirInFlight.current = true
    setError(null)
    setInfoNotice(null)
    setBusyAction('fundHeir')
    try {
      const passphrase = requirePassphrase()
      const res = await submitHeirFundingTx({
        passphrase,
        rpc,
        settings,
        destinationIdentity: pendingKit.beneficiaryIdentity,
        amountQu: amount,
      })
      onSessionUnlocked(true)
      if (heirFundingBaselineRef.current === null) {
        heirFundingBaselineRef.current = walletBalanceQu
      }
      pendingHeirFundingQuRef.current += Number(amount)
      setLastTxBanner({
        label: `Heir address funded (${formatQu(amount)})`,
        txId: res.receipt.txId,
      })
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Heir funding failed')
    } finally {
      fundHeirInFlight.current = false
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

    if (isOffchain) {
      setBusyAction('createVault')
      try {
        const passphrase = requirePassphrase()
        const tag4 =
          pendingKit.kitCheckTag4 ??
          computeKitCheckTag4(pendingKit.commitHash32, pendingKit.salt32)
        const nextNonce = (vault?.vaultNonce ?? 0n) + 1n
        const hasKitPass =
          pendingKit.kit.offchainClaim?.wrapMode === 'passphrase-argon2id'

        const res = await submitOffchainHeartbeatTx({
          passphrase,
          rpc,
          settings,
          beneficiaryCommitHash32: pendingKit.commitHash32,
          kitCheckTag4: tag4,
          vaultNonce: nextNonce,
          graceEpochs,
          nudgeEpochs,
          challengeEpochs,
          hasKitPassphrase: hasKitPass,
        })
        onSessionUnlocked(true)

        await Promise.all([
          saveEncryptedLocalKitRecovery({ kit: pendingKit.kit }),
          saveLocalVaultUxMeta(identity, {
            lastHeirAddress: pendingKit.beneficiaryIdentity,
            heirKitConfirmedAt: new Date().toISOString(),
            lastKitConfirmationCode: pendingKit.confirmationCode,
            lastKitCheckTagHex: pendingKit.kit.offchainClaim?.kitCheckTagHex,
            hasKitPassphrase: hasKitPass,
          }),
        ])
        setSavedHeirAddress(pendingKit.beneficiaryIdentity)
        setRedownloadHeirAddress(pendingKit.beneficiaryIdentity)
        setLastTxBanner({
          label: 'Vault Anchored on Qubic (0 Qu)',
          txId: res.receipt.txId,
        })
        setPendingKit(null)
        await onRefresh()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Anchor broadcast failed')
      } finally {
        setBusyAction(null)
      }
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
    if (isOffchain) {
      setDrawer('none')
      await onRefresh()
      return
    }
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
      const res =
        isOffchain && vault?.found
          ? await submitOffchainExtendGraceTx({
              passphrase,
              rpc,
              settings,
              beneficiaryCommitHash32: vault.activeBeneficiaryCommitHash32,
              kitCheckTag4: resolveCurrentKitCheckTag4(),
              vaultNonce: vault.vaultNonce,
              graceEpochs: vault.graceEpochs,
              nudgeEpochs: vault.nudgeEpochs,
              challengeEpochs: vault.challengeEpochs,
              extraEpochs: vacationEpochs,
              hasKitPassphrase:
                vault.provenance.mode === 'offchain'
                  ? vault.provenance.hasKitPassphraseHint
                  : false,
            })
          : await submitExtendGraceTx({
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
      if (isOffchain) {
        const passphrase = requirePassphrase()
        const rebuilt = await rebuildOffchainKitFromLocalRecovery({
          passphrase,
          kitPassphrase: redownloadKitPassphrase.trim() || undefined,
          networkLabel: settings.networkLabel,
          contractIndex: settings.contractIndex,
        })
        onSessionUnlocked(true)
        downloadJsonFile(
          `QKeep_Heir_Recovery_Kit_${identity.slice(0, 8)}_${rebuilt.confirmationCode}.json`,
          rebuilt.kit,
        )
        setInfoNotice(
          `Re-exported heir kit (${rebuilt.confirmationCode}) from encrypted local vault recovery seal.`,
        )
        return
      }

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
      setError(err instanceof Error ? err.message : 'Failed to re-download heir kit')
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
      if (isOffchain && vault?.found) {
        const tag4 =
          rotateKit.kitCheckTag4 ??
          computeKitCheckTag4(rotateKit.commitHash32, rotateKit.salt32)
        const hasKitPass =
          rotateKit.kit.offchainClaim?.wrapMode === 'passphrase-argon2id'
        const res = await submitOffchainUpdateBeneficiaryTx({
          passphrase,
          rpc,
          settings,
          newBeneficiaryCommitHash32: rotateKit.commitHash32,
          newKitCheckTag4: tag4,
          vaultNonce: vault.vaultNonce,
          hasKitPassphrase: hasKitPass,
        })
        onSessionUnlocked(true)
        await Promise.all([
          saveEncryptedLocalKitRecovery({ kit: rotateKit.kit }),
          saveLocalVaultUxMeta(identity, {
            lastHeirAddress: rotateKit.beneficiaryIdentity,
            heirKitConfirmedAt: new Date().toISOString(),
            lastKitConfirmationCode: rotateKit.confirmationCode,
            lastKitCheckTagHex: rotateKit.kit.offchainClaim?.kitCheckTagHex,
            hasKitPassphrase: hasKitPass,
          }),
        ])
        setLastTxBanner({
          label: 'Beneficiary Rotation Scheduled (0 Qu)',
          txId: res.receipt.txId,
        })
      } else {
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
        setLastTxBanner({ label: 'updateBeneficiary Broadcast', txId: res.receipt.txId })
      }
      setSavedHeirAddress(rotateKit.beneficiaryIdentity)
      setRedownloadHeirAddress(rotateKit.beneficiaryIdentity)
      setRotateKit(null)
      setDrawer('none')
      await onRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Beneficiary rotation failed')
    } finally {
      setBusyAction(null)
    }
  }

  async function handleVerifyOrTriggerNudge() {
    setError(null)
    setInfoNotice(null)
    if (isOffchain) {
      setBusyAction('verifyChain')
      try {
        await onRefresh(true)
        setInfoNotice(
          `Cold-start chain audit verified against signed archive history (Commit ${vault?.activeBeneficiaryCommitHex.slice(0, 12) ?? '—'}…).`,
        )
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Chain audit failed')
      } finally {
        setBusyAction(null)
      }
      return
    }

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
      if (isOffchain && vault?.found) {
        const cleanDest = sweepDestAddress.trim().toUpperCase()
        const liveBal = walletBalanceQu ?? vault.balanceQu
        if (cleanDest) {
          if (!isValidQubicAddress(cleanDest) || cleanDest === identity) {
            throw new Error(
              'Enter a valid external 60-character Qubic address to sweep funds (or leave blank to deactivate in-place).',
            )
          }
        }
        const sweepAmount = cleanDest && liveBal > 0n ? liveBal : 0n
        const res = await submitOffchainCancelWithdrawTx({
          passphrase,
          rpc,
          settings,
          vaultNonce: vault.vaultNonce,
          ...(cleanDest ? { withdrawToIdentity: cleanDest, withdrawAmountQu: sweepAmount } : {}),
        })
        onSessionUnlocked(true)
        setLastTxBanner({
          label:
            sweepAmount > 0n
              ? `Vault Closed & Swept ${formatQu(sweepAmount)}`
              : 'Vault Deactivated (0 Qu)',
          txId: res.receipt.txId,
        })
        setDrawer('none')
        await onRefresh()
        return
      }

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

  const totalWindowEpochs = Math.max(1, (vault?.graceEpochs ?? 4) + (vault?.extraGraceEpochs ?? 0))
  // NIT-1: drive the arc from the refined hours estimate for ALIVE vaults so the
  // ring fill matches the center countdown (integer-epoch ratio drew a 100% ring
  // while the center read 11d of 14d).
  const progressRatio = hasActiveVault
    ? Math.max(
        0.06,
        Math.min(
          1,
          vault?.state === VaultState.ALIVE &&
            Number.isFinite(deadlineEval.remainingHoursEstimate) &&
            deadlineEval.remainingHoursEstimate > 0
            ? deadlineEval.remainingHoursEstimate / (totalWindowEpochs * HOURS_PER_EPOCH)
            : deadlineEval.remainingEpochsToGrace / totalWindowEpochs,
        ),
      )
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

  const offchainProvenance =
    vault?.provenance.mode === 'offchain' ? vault.provenance : null
  const isMainnetExplorer =
    settings.primaryRpcUrl.includes('qubic.org') ||
    settings.preset === 'mainnet-offchain' ||
    settings.preset === 'mainnet'
  const protectedBalanceQu = isOffchain
    ? (walletBalanceQu ?? vault?.balanceQu ?? 0n)
    : (vault?.balanceQu ?? 0n)

  return (
    <div className="space-y-3 p-3.5 text-xs">
      {/* Wallet balance & chain clock bar */}
      <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-slate-400">
            {isOffchain ? 'Vault Address Balance' : 'Wallet Balance'}
          </div>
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

      {/* Session Passphrase Unlock Bar */}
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
              title={
                isOffchain
                  ? 'Re-exports your recovery kit from your encrypted local keystore seal.'
                  : 'Rebuilds kit from on-chain salt (v0.2).'
              }
              className="flex items-center gap-1 rounded bg-slate-900/80 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              <span>
                {busyAction === 'redownloadKit' ? 'Rebuilding...' : 'Re-download heir kit'}
              </span>
            </button>
          </div>

          {isOffchain && protectedBalanceQu === 0n && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-1.5 text-[10px] text-amber-200">
              Vault anchored with <strong>0 Qu</strong> — send Qu to your vault address anytime to
              protect funds.
            </div>
          )}

          {offchainProvenance && offchainProvenance.droppedPendingTxIds.length > 0 && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-[10px] text-rose-200">
              A recent anchor transaction missed its target tick before inclusion. Click{' '}
              <strong>Send Heartbeat</strong> to re-broadcast.
            </div>
          )}

          {/* Emergency Veto Alert when CLAIMABLE */}
          {vault.state === VaultState.CLAIMABLE && (
            <div className="animate-pulse rounded-xl border border-rose-500 bg-rose-950/70 p-3 text-rose-100">
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <ShieldAlert className="h-4 w-4" />
                <span>
                  CLAIM INITIATED — VETO BEFORE{' '}
                  {deadlineEval.deadlineDateLabel ??
                    formatEpochWithDate(vault.claimFinalizeEpoch, currentEpoch)}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-rose-200">
                Revealed Heir:{' '}
                <span className="break-all font-mono">
                  {vault.revealedBeneficiaryIdentity ?? 'Unknown'}
                </span>
              </p>
              {isOffchain && (
                <button
                  type="button"
                  onClick={() => setDrawer('cancel')}
                  className="mt-1.5 text-[10px] font-semibold text-amber-300 underline"
                >
                  Suspect stolen kit? Open Emergency Sweep to move funds immediately →
                </button>
              )}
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
                    {deadlineEval.deadlineDateLabel ??
                      formatEpochWithDate(vault.effectiveGraceDeadlineEpoch, currentEpoch)}
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-100">
                  {deadlineEval.headline}
                </div>
                <div className="text-[10px] leading-snug text-slate-400">
                  {deadlineEval.subline}
                </div>
                {deadlineEval.epochDetails && (
                  <details className="text-[9px] text-slate-500">
                    <summary className="cursor-pointer select-none">Epoch details</summary>
                    <span className="mt-0.5 block font-mono leading-snug">
                      {deadlineEval.epochDetails}
                    </span>
                  </details>
                )}
                <div className="rounded-lg bg-slate-950/90 px-2.5 py-1.5">
                  <div className="text-[9px] uppercase text-slate-500">
                    {isOffchain ? 'Protected Vault Balance' : 'Locked Vault Custody'}
                  </div>
                  <div className="font-mono text-xs font-bold text-emerald-400">
                    {formatQu(protectedBalanceQu)}
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
                  <span>
                    Claim Open:{' '}
                    {deadlineEval.deadlineDateMs !== null &&
                    vault.claimOpenEpoch >= vault.effectiveGraceDeadlineEpoch
                      ? (formatEstimatedUtcDate(
                            deadlineEval.deadlineDateMs +
                              (vault.claimOpenEpoch - vault.effectiveGraceDeadlineEpoch) *
                                HOURS_PER_EPOCH *
                                3_600_000,
                          ) ?? formatEpochWithDate(vault.claimOpenEpoch, currentEpoch))
                      : formatEpochWithDate(vault.claimOpenEpoch, currentEpoch)}
                    {vault.claimOpenEpoch > currentEpoch
                      ? ` (in ${formatEpochsAsDuration(vault.claimOpenEpoch - currentEpoch)})`
                      : vault.claimOpenEpoch <= currentEpoch
                        ? ' (now open)'
                        : ''}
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

            {/* Off-Chain Anchor Provenance Strip */}
            {offchainProvenance && (
              <div className="mt-2.5 flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/75 px-2.5 py-1 text-[10px] text-slate-400">
                <span>
                  {offchainProvenance.anchorStatus === 'pending-confirmation'
                    ? 'Pending Archive Confirmation…'
                    : offchainProvenance.anchorStatus === 'archive-lagging'
                      ? 'Anchored (Archive Catching Up)'
                      : `Anchored • Tick #${offchainProvenance.lastLivenessTick.toLocaleString()}`}
                  {offchainProvenance.kitCheckTagHex
                    ? ` • Tag #${offchainProvenance.kitCheckTagHex}`
                    : ''}
                </span>
                {isMainnetExplorer && offchainProvenance.lastLivenessTxId && (
                  <a
                    href={`https://explorer.qubic.org/network/tx/${offchainProvenance.lastLivenessTxId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-0.5 text-emerald-400 hover:underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                )}
              </div>
            )}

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
              <span>{isOffchain ? 'Fund' : 'Deposit'}</span>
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
              onClick={() => void handleVerifyOrTriggerNudge()}
              title={
                isOffchain
                  ? 'Verify full chain archive & SchnorrQ signatures from scratch'
                  : `Warning lights ${vault.nudgeCount}/3 — invoke permissionless triggerNudge once the grace period expires`
              }
              className="flex flex-col items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-[10px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              {isOffchain ? (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <BellRing className="h-3.5 w-3.5" />
              )}
              <span>{isOffchain ? 'Audit' : 'Nudge'}</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawer(drawer === 'cancel' ? 'none' : 'cancel')}
              className={`flex flex-col items-center gap-1 rounded-lg border p-2 text-[10px] transition ${
                drawer === 'cancel'
                  ? 'border-rose-500 bg-rose-950/40 text-rose-300'
                  : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>{isOffchain ? 'Sweep' : 'Withdraw'}</span>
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
                  value={vacationDraft ?? String(vacationEpochs)}
                  onChange={(e) => setVacationDraft(e.target.value)}
                  onBlur={() => {
                    if (vacationDraft !== null) {
                      const parsed = parseInt(vacationDraft, 10)
                      if (!Number.isNaN(parsed)) setVacationEpochs(clampEpochs(parsed, 1, 26))
                      setVacationDraft(null)
                    }
                  }}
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
              {/* Re-download lost kit */}
              <div className="space-y-1.5 rounded-lg border border-emerald-500/25 bg-slate-950/70 p-2.5">
                <div className="font-semibold text-emerald-300">Lost Your Original Heir Kit?</div>
                {isOffchain ? (
                  <>
                    <p className="text-[10px] text-slate-400">
                      Re-export your active kit from the encrypted recovery seal stored on this
                      device (salt is never published on-chain).
                    </p>
                    <input
                      type="password"
                      value={redownloadKitPassphrase}
                      onChange={(e) => setRedownloadKitPassphrase(e.target.value)}
                      placeholder="Optional: new Kit Unlock Passphrase (leave blank for bearer kit)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-100"
                    />
                  </>
                ) : (
                  <>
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
                  </>
                )}
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRedownloadHeirKit()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-slate-900 py-1.5 font-medium text-emerald-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {busyAction === 'redownloadKit' ? 'Re-exporting Kit...' : 'Re-download heir kit'}
                  </span>
                </button>
              </div>

              {/* Rotate beneficiary */}
              <div className="space-y-2 border-t border-slate-800 pt-2.5">
                <div className="font-semibold text-slate-200">
                  Rotate Beneficiary (Delayed Activation: +
                  {Math.max(1, Math.floor(vault.graceEpochs / 2))} ep)
                </div>

                {isOffchain && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 p-2 text-[10px] text-amber-200">
                    <strong>Security note:</strong> Soft rotation on the same vault address updates
                    on-chain commitment checks for lost/undelivered kits. To revoke a bearer kit
                    already handed to an ex-heir, use <strong>Sweep</strong> to move funds to a new
                    vault seed.
                  </div>
                )}

                <HeirWizard
                  principalIdentity={identity}
                  vaultMode={vaultMode}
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
                  onBuildOffchainClaim={isOffchain ? handleBuildOffchainClaimMaterial : undefined}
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
                {isOffchain
                  ? `Close Vault / Sweep Balance (${formatQu(protectedBalanceQu)})`
                  : `Cancel Vault & Withdraw 100% (${formatQu(vault.balanceQu)})`}
              </div>
              <p className="text-[11px] text-rose-300/90">
                {isOffchain
                  ? 'Broadcasts OP_CANCEL_WITHDRAW to mark this vault VETOED / RESET. Optionally enter an external Qubic address below to sweep 100% of Qu atomically (0 Qu fee).'
                  : 'Zero protocol fee while alive. Immediately refunds 100% of principal custody and marks vault VETOED / RESET.'}
              </p>
              {isOffchain && (
                <input
                  type="text"
                  value={sweepDestAddress}
                  onChange={(e) => setSweepDestAddress(e.target.value.toUpperCase())}
                  placeholder="Optional: 60-char destination address to sweep 100% Qu"
                  className="w-full rounded-lg border border-rose-500/40 bg-slate-950 px-2.5 py-1.5 font-mono text-[10px] text-slate-100"
                />
              )}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCancelVault()}
                className="w-full rounded-lg bg-rose-600 py-2 font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {isOffchain
                  ? sweepDestAddress.trim()
                    ? 'Confirm Sweep & Close Vault'
                    : 'Deactivate Vault In-Place (0 Qu)'
                  : 'Confirm Full Withdrawal'}
              </button>
            </div>
          )}
        </>
      ) : (
        /* FIRST-RUN SETUP CHECKLIST + GUIDED FLOW */
        <div className="space-y-3">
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
            <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/85 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-emerald-400">
                  {isOffchain
                    ? 'Anchor Vault on Qubic'
                    : 'Lock Deposit & Create QKeep Vault'}
                </span>
                <button
                  type="button"
                  onClick={() => setFocusedSetupPanel('fund')}
                  className="text-[10px] text-emerald-400 hover:underline"
                >
                  Show Deposit QR
                </button>
              </div>

              {!isOffchain && (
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
              )}

              {/* Timers — human units, stored as epochs on-chain */}
              <div className="space-y-1.5">
                {(
                  [
                    { key: 'grace' as const, label: 'Grace', min: 2, max: 52, value: graceEpochs, setValue: setGraceEpochs },
                    { key: 'nudge' as const, label: 'Nudge', min: 1, max: 12, value: nudgeEpochs, setValue: setNudgeEpochs },
                    { key: 'challenge' as const, label: 'Challenge', min: 1, max: 12, value: challengeEpochs, setValue: setChallengeEpochs },
                  ] as const
                ).map((t) => {
                  const unit = timerUnits[t.key]
                  return (
                    <div key={t.key} className="rounded-lg border border-slate-800 bg-slate-950/60 p-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <label className="text-[10px] font-medium text-slate-300">{t.label}</label>
                        <span className="text-[9px] text-slate-500">
                          {unitBoundaryLabel(unit, t.min)} – {unitBoundaryLabel(unit, t.max)}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="number"
                          min={0}
                          value={timerDrafts[t.key] ?? String(epochsToUnitValue(t.value, unit))}
                          onChange={(e) => setTimerDrafts((d) => ({ ...d, [t.key]: e.target.value }))}
                          onBlur={() => {
                            const draft = timerDrafts[t.key]
                            if (draft !== null) {
                              const raw = parseFloat(draft)
                              if (Number.isFinite(raw)) {
                                t.setValue(clampEpochs(raw * UNIT_TO_EPOCHS[unit], t.min, t.max))
                                setPendingKit(null)
                              }
                              setTimerDrafts((d) => ({ ...d, [t.key]: null }))
                            }
                          }}
                          className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                        />
                        <select
                          value={unit}
                          onChange={(e) => {
                            setTimerUnits((u) => ({ ...u, [t.key]: e.target.value as TimerUnit }))
                            setTimerDrafts((d) => ({ ...d, [t.key]: null }))
                          }}
                          className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-1 py-1 text-[10px] text-slate-300"
                        >
                          {TIMER_UNITS.map((u) => (
                            <option key={u} value={u}>
                              {u}s
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="mt-0.5 text-[9px] text-slate-500">
                        {formatEpochsAsDuration(t.value)} • {t.value} epoch{t.value === 1 ? '' : 's'} on-chain
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="text-[10px] text-slate-400">
                Total silence before heir payout: {formatEpochsAsDuration(graceEpochs + nudgeEpochs + challengeEpochs)} (
                {graceEpochs + nudgeEpochs + challengeEpochs} epochs) •{' '}
                {isOffchain ? '0 Qu anchor & 0% claim fee.' : '0 Qu fee while alive.'}
              </div>

              <HeirWizard
                principalIdentity={identity}
                vaultMode={vaultMode}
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
                onBuildOffchainClaim={isOffchain ? handleBuildOffchainClaimMaterial : undefined}
              />

              {pendingKit && (
                <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2.5">
                  <div className="text-[10px] font-semibold text-slate-300">
                    Fund heir address (optional)
                  </div>
                  <div className="text-[9px] leading-relaxed text-slate-500">
                    Optional activation dust: a small balance lets the heir address get its own
                    0-Qu transactions included later. The claim-initiate is signed by your vault
                    key, so the heir needs no balance of its own to claim.
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      value={heirFundingAmount}
                      onChange={(e) => setHeirFundingAmount(e.target.value)}
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                    />
                    <span className="text-[10px] text-slate-400">Qu</span>
                    <button
                      type="button"
                      onClick={() => void handleFundHeir()}
                      disabled={busyAction !== null}
                      className="shrink-0 rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {busyAction === 'fundHeir' ? 'Sending…' : 'Send to heir'}
                    </button>
                  </div>
                  <div className="break-all font-mono text-[9px] text-slate-500">
                    To: {pendingKit.beneficiaryIdentity}
                  </div>
                </div>
              )}

              {!isOffchain && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowContacts(!showContacts)}
                    className="text-left text-[11px] font-medium text-emerald-400 hover:underline"
                  >
                    {showContacts ? '▾ Hide' : '▸ Optional:'} Encrypted OC Nudge Contacts (Telegram
                    / Email)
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
                </>
              )}

              <button
                type="button"
                disabled={!pendingKit || busyAction !== null}
                onClick={() => void handleCreateVault()}
                className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-bold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 disabled:opacity-40"
              >
                {busyAction === 'createVault'
                  ? isOffchain
                    ? 'Signing & Anchoring on Qubic...'
                    : 'Signing & Broadcasting createVault...'
                  : isOffchain
                    ? '2. Sign & Anchor Vault (0 Qu, Feeless)'
                    : '2. Sign & Create QKeep Vault'}
              </button>
            </div>
          )}
        </div>
      )}

      {infoNotice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-[11px] text-emerald-200">
          {infoNotice}
        </div>
      )}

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
