import { Check, CheckCircle2, Copy, FileUp, KeyRound, Lock, ShieldAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { type DecodedVaultView } from '../lib/qkeep/codec'
import { QKEEP_BPS_DENOMINATOR, QK_CLAIM_ONLY_FEE_BPS, SHOW_SC_CUSTODY_MODE, VAULT_STATE_LABELS, VaultState, formatQu } from '../lib/qkeep/constants'
import { formatEpochsAsDuration } from '../lib/qkeep/constants'
import {
  type OffchainClaimVerificationReport,
  submitOffchainFinalizeClaimTx,
  submitOffchainInitiateClaimTx,
  verifyOffchainKitAgainstChain,
} from '../lib/qkeep/offchain-heir'
import { parseAndVerifyHeirRecoveryKit } from '../lib/qkeep/recovery-kit'
import { formatEpochWithDate } from '../lib/qkeep/setup-checklist'
import { submitFinalizeClaimTx, submitInitiateClaimTx } from '../lib/qkeep/transactions'
import {
  QKeepRpcClient,
  resolveVaultMode,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'

interface HeirClaimTabProps {
  currentEpoch: number
  settings: QKeepNetworkSettings
  sessionPassphrase?: string
  sessionUnlocked?: boolean
  onSessionPassphrase?: (pass: string) => void
  onSessionUnlocked?: (unlocked: boolean) => void
  standalone?: boolean
}

export function HeirClaimTab({
  currentEpoch,
  settings,
  sessionPassphrase = '',
  sessionUnlocked = false,
  onSessionPassphrase,
  onSessionUnlocked,
  standalone = false,
}: HeirClaimTabProps) {
  const [kitText, setKitText] = useState('')
  const [passphraseInput, setPassphraseInput] = useState(sessionPassphrase)
  const [kitPassphraseInput, setKitPassphraseInput] = useState('')
  const [targetVault, setTargetVault] = useState<DecodedVaultView | null>(null)
  const [offchainReport, setOffchainReport] = useState<OffchainClaimVerificationReport | null>(null)
  const [chainEpoch, setChainEpoch] = useState(currentEpoch)
  const [busy, setBusy] = useState<string | null>(null)
  const [txBanner, setTxBanner] = useState<{ label: string; txId: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copiedHeirSeed, setCopiedHeirSeed] = useState(false)

  const rpc = useMemo(() => new QKeepRpcClient(settings), [settings])
  const effectivePassphrase = sessionPassphrase || passphraseInput

  const parsedKit = useMemo(() => {
    if (!kitText.trim()) return null
    try {
      return parseAndVerifyHeirRecoveryKit(kitText)
    } catch {
      return null
    }
  }, [kitText])

  const isOffchainKit = useMemo(() => {
    if (parsedKit) {
      if (parsedKit.kit.offchainClaim || parsedKit.kit.vaultMode === 'offchain') return true
      if (parsedKit.kit.vaultMode === 'contract') return SHOW_SC_CUSTODY_MODE
      return resolveVaultMode(settings) === 'offchain'
    }
    return resolveVaultMode(settings) === 'offchain'
  }, [parsedKit, settings])

  async function inspectTargetVault(rawJson: string) {
    setError(null)
    setTxBanner(null)
    try {
      const verified = parseAndVerifyHeirRecoveryKit(rawJson)
      if (verified.kit.vaultMode === 'contract' && !SHOW_SC_CUSTODY_MODE) {
        setError('This kit was created for Smart Contract custody mode, which is not active in this build.')
        // Clear any vault inspected under a PREVIOUS kit — a stale targetVault sharing the
        // commit hash would leave claim buttons live for a rejected contract kit.
        setTargetVault(null)
        setOffchainReport(null)
        setBusy(null)
        return
      }
      setBusy('lookup')

      const treatAsOffchain = Boolean(
        verified.kit.offchainClaim ||
          verified.kit.vaultMode === 'offchain' ||
          (!verified.kit.vaultMode && resolveVaultMode(settings) === 'offchain'),
      )

      if (treatAsOffchain) {
        const report = await verifyOffchainKitAgainstChain({
          kitJsonText: rawJson,
          rpc,
          settings,
        })
        setOffchainReport(report)
        setTargetVault(report.vaultView)
        if (report.currentEpoch > 0) setChainEpoch(report.currentEpoch)
      } else {
        setOffchainReport(null)
        const [vault, tickSnap] = await Promise.all([
          rpc.getVault(verified.kit.principalIdentity),
          rpc
            .getTickSnapshot()
            .catch(() => ({ epoch: currentEpoch, tick: 0, endpointUsed: '' })),
        ])
        setTargetVault(vault)
        if (tickSnap.epoch > 0) setChainEpoch(tickSnap.epoch)
      }
    } catch (err) {
      setTargetVault(null)
      setOffchainReport(null)
      setError(err instanceof Error ? err.message : 'Invalid Heir Recovery Kit')
    } finally {
      setBusy(null)
    }
  }

  function requireContractKeystorePassphrase(): string | undefined {
    if (sessionUnlocked) {
      return undefined
    }
    const p = effectivePassphrase.trim()
    if (!p) {
      throw new Error('Enter your QKeep keystore passphrase to sign the contract claim transaction.')
    }
    onSessionPassphrase?.(p)
    return p
  }

  async function handleInitiateClaim() {
    if (!parsedKit) return
    setError(null)
    setBusy('initiate')
    try {
      if (isOffchainKit) {
        const res = await submitOffchainInitiateClaimTx({
          kit: parsedKit.kit,
          kitPassphrase: kitPassphraseInput.trim() || undefined,
          rpc,
          settings,
        })
        setTxBanner({
          label: 'Claim Initiated (0 Qu — Challenge Window Open)',
          txId: res.receipt.txId,
        })
      } else {
        const passphrase = requireContractKeystorePassphrase()
        const res = await submitInitiateClaimTx({
          passphrase,
          rpc,
          settings,
          principalPublicKey32: parsedKit.principalPublicKey32,
          beneficiaryPublicKey32: parsedKit.beneficiaryPublicKey32,
          salt32: parsedKit.salt32,
        })
        onSessionUnlocked?.(true)
        setTxBanner({ label: 'Contract initiateClaim Broadcast', txId: res.receipt.txId })
      }
      await inspectTargetVault(kitText)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'initiateClaim failed')
    } finally {
      setBusy(null)
    }
  }

  async function handleFinalizeClaim() {
    if (!parsedKit) return
    setError(null)
    setBusy('finalize')
    try {
      if (isOffchainKit) {
        const res = await submitOffchainFinalizeClaimTx({
          kit: parsedKit.kit,
          kitPassphrase: kitPassphraseInput.trim() || undefined,
          rpc,
          settings,
        })
        setTxBanner({
          label: `Swept ${formatQu(res.sweptAmountQu)} to Heir (0% Fee)`,
          txId: res.receipt.txId,
        })
      } else {
        const passphrase = requireContractKeystorePassphrase()
        const res = await submitFinalizeClaimTx({
          passphrase,
          rpc,
          settings,
          principalPublicKey32: parsedKit.principalPublicKey32,
        })
        onSessionUnlocked?.(true)
        setTxBanner({ label: 'Contract finalizeClaim Broadcast', txId: res.receipt.txId })
      }
      await inspectTargetVault(kitText)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'finalizeClaim failed')
    } finally {
      setBusy(null)
    }
  }

  const commitMatchesOnChain =
    Boolean(parsedKit && targetVault?.found) &&
    targetVault?.activeBeneficiaryCommitHex === parsedKit?.computedCommitHashHex

  const grossQu = targetVault?.balanceQu ?? 0n
  const estFeeQu = isOffchainKit ? 0n : (grossQu * QK_CLAIM_ONLY_FEE_BPS) / QKEEP_BPS_DENOMINATOR
  const estNetQu = grossQu - estFeeQu

  const requiresKitPassphrase =
    isOffchainKit && parsedKit?.kit.offchainClaim?.wrapMode === 'passphrase-argon2id'

  const canClickInitiate = isOffchainKit
    ? Boolean(offchainReport?.canInitiateClaim)
    : commitMatchesOnChain

  const canClickFinalize = isOffchainKit
    ? Boolean(offchainReport?.canFinalizeClaim && !offchainReport?.vetoDetected)
    : targetVault?.state === VaultState.CLAIMABLE

  return (
    <div className="space-y-3 p-3.5 text-xs">
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-emerald-400">
            <KeyRound className="h-4 w-4" />
            <span>Beneficiary Commit-Reveal Claim Portal</span>
          </div>
          {parsedKit && isOffchainKit && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
              {isOffchainKit ? 'MAINNET KIT' : `SC #${parsedKit.kit.contractIndex}`}
            </span>
          )}
        </div>
        <p className="mt-1 text-[11px] text-slate-400">
          Load your <code className="text-slate-300">Heir_Recovery_Kit.json</code> to verify the K12
          commitment against the Qubic ledger and execute the two-step inheritance claim (
          {isOffchainKit
            ? '0-Qu initiate → challenge window → 100% balance sweep'
            : 'initiateClaim → challenge window → finalizeClaim'}
          ).
        </p>
      </div>

      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950 py-2.5 text-emerald-400 hover:border-emerald-500">
          <FileUp className="h-4 w-4" />
          <span>Select Heir_Recovery_Kit.json</span>
          <input
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              const reader = new FileReader()
              reader.onload = () => {
                const txt = typeof reader.result === 'string' ? reader.result : ''
                setKitText(txt)
                void inspectTargetVault(txt)
              }
              reader.readAsText(file)
            }}
          />
        </label>

        <textarea
          rows={3}
          value={kitText}
          onChange={(e) => setKitText(e.target.value)}
          placeholder="Or paste Heir_Recovery_Kit.json contents here..."
          className="w-full rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[10px] text-slate-200 focus:border-emerald-500 focus:outline-none"
        />

        <button
          type="button"
          disabled={!kitText.trim() || busy !== null}
          onClick={() => void inspectTargetVault(kitText)}
          className="w-full rounded-lg bg-slate-800 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          {busy === 'lookup'
            ? 'Verifying Kit & Reconciling Chain History...'
            : 'Verify Kit & Query Vault Status'}
        </button>
      </div>

      {parsedKit && isOffchainKit && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/90 p-3 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">K12 Preimage Verification</span>
            <span className="flex items-center gap-1 text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Valid ({parsedKit.kit.domainTag})</span>
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            Vault / Principal:{' '}
            <span className="break-all font-mono text-slate-200">
              {parsedKit.kit.principalIdentity}
            </span>
          </div>
          <div className="text-[10px] text-slate-400">
            Beneficiary:{' '}
            <span className="break-all font-mono text-emerald-300">
              {parsedKit.kit.beneficiaryIdentity}
            </span>
          </div>

          {parsedKit.kit.heirSeed && (
            <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-950/30 px-2 py-1.5 text-[10px] text-amber-200">
              <span>Kit includes the destination heir account seed (55-char).</span>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(parsedKit.kit.heirSeed ?? '')
                  setCopiedHeirSeed(true)
                  setTimeout(() => setCopiedHeirSeed(false), 1800)
                }}
                className="flex shrink-0 items-center gap-1 rounded bg-slate-900 px-1.5 py-0.5 text-amber-300 hover:bg-slate-800"
              >
                {copiedHeirSeed ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedHeirSeed ? 'Copied' : 'Copy Seed'}</span>
              </button>
            </div>
          )}

          {targetVault && (
            <div className="mt-2 space-y-1.5 rounded-lg bg-slate-950 p-2.5">
              {!targetVault.found ? (
                <div className="text-rose-400">
                  {isOffchainKit
                    ? 'No anchored vault found on-chain for this principal.'
                    : 'No vault found on-chain for this principal.'}
                </div>
              ) : (
                <>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Reconciled Chain State:</span>
                    <span className="font-bold text-slate-100">
                      {VAULT_STATE_LABELS[targetVault.state]} (Current Ep {chainEpoch || '—'})
                    </span>
                  </div>
                  {isOffchainKit && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">SchnorrQ Anchor Audit:</span>
                      <span className="text-emerald-400">Verified Signed History</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-400">Commitment Match:</span>
                    <span className={commitMatchesOnChain ? 'text-emerald-400' : 'text-rose-400'}>
                      {commitMatchesOnChain
                        ? parsedKit.kit.offchainClaim?.kitCheckTagHex
                          ? `Matches Active (#${parsedKit.kit.offchainClaim.kitCheckTagHex})`
                          : 'Matches Active On-Chain Commit'
                        : 'Commit Mismatch'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">
                      {isOffchainKit
                        ? 'Net Heir Payout (0% fee):'
                        : 'Net Heir Payout (after 0.25% fee):'}
                    </span>
                    <span className="font-mono font-semibold text-emerald-400">
                      {formatQu(estNetQu)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>
                      Claim Opens: {formatEpochWithDate(targetVault.claimOpenEpoch, chainEpoch)}
                      {targetVault.claimOpenEpoch > chainEpoch
                        ? ` (in ${formatEpochsAsDuration(targetVault.claimOpenEpoch - chainEpoch)})`
                        : ''}
                    </span>
                    <span>
                      Finalize Eligible:{' '}
                      {targetVault.state === VaultState.CLAIMABLE
                        ? formatEpochWithDate(targetVault.claimFinalizeEpoch, chainEpoch)
                        : `+${targetVault.challengeEpochs} ep after initiate`}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}

          {offchainReport?.blockingReason && (
            <div
              className={`rounded-lg border px-2.5 py-1.5 text-[10px] ${
                offchainReport.vetoDetected
                  ? 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                  : 'border-amber-500/30 bg-amber-950/30 text-amber-200'
              }`}
            >
              {offchainReport.blockingReason}
            </div>
          )}

          {isOffchainKit ? (
            requiresKitPassphrase && (
              <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <input
                  type="password"
                  value={kitPassphraseInput}
                  onChange={(e) => setKitPassphraseInput(e.target.value)}
                  placeholder="Enter Kit Unlock Passphrase (from principal)"
                  className="w-full bg-transparent text-xs text-slate-100 focus:outline-none"
                />
              </div>
            )
          ) : (
            !standalone &&
            !sessionUnlocked &&
            !sessionPassphrase && (
              <input
                type="password"
                value={passphraseInput}
                onChange={(e) => setPassphraseInput(e.target.value)}
                placeholder="Extension keystore passphrase to sign contract claim tx"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              />
            )
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={busy !== null || !canClickInitiate}
              onClick={() => void handleInitiateClaim()}
              className="rounded-lg bg-amber-600 py-2 font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
            >
              {busy === 'initiate'
                ? 'Signing...'
                : isOffchainKit
                  ? '1. Initiate Claim (0 Qu)'
                  : '1. Initiate Claim'}
            </button>
            <button
              type="button"
              disabled={busy !== null || !canClickFinalize}
              onClick={() => void handleFinalizeClaim()}
              className="rounded-lg bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              {busy === 'finalize'
                ? 'Sweeping...'
                : isOffchainKit
                  ? '2. Sweep Vault Balance'
                  : '2. Finalize Payout'}
            </button>
          </div>
        </div>
      )}

      {txBanner && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-[10px] text-emerald-200">
          <div className="font-semibold text-emerald-300">{txBanner.label}</div>
          <div className="mt-0.5 break-all font-mono">txId: {txBanner.txId}</div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 p-2.5 text-[11px] text-rose-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
