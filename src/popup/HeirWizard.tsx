import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  Sparkles,
  UserCheck,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  buildKitForHeirSelection,
  deriveHeirFromPastedSeed,
  generateHeirAccount,
  validatePastedHeirAddress,
  type BuiltHeirWizardKit,
  type HeirWizardMode,
} from '../lib/qkeep/heir-wizard'
import { computeKitCheckTag4 } from '../lib/qkeep/offchain-anchor'
import { type QKeepVaultMode } from '../lib/qkeep/offchain-types'
import { type OffchainKitClaimMaterialV1 } from '../lib/qkeep/recovery-kit'

interface HeirWizardProps {
  principalIdentity: string
  vaultMode?: QKeepVaultMode
  contractIndex: number
  networkLabel: string
  graceEpochs: number
  nudgeEpochs: number
  challengeEpochs: number
  downloadPrefix?: string
  kit: BuiltHeirWizardKit | null
  confirmCodeInput: string
  onConfirmCodeChange: (value: string) => void
  onKitBuilt: (built: BuiltHeirWizardKit) => void
  onKitCleared: () => void
  onError: (message: string | null) => void
  onBuildOffchainClaim?: (params: {
    commitHash32: Uint8Array
    salt32: Uint8Array
    kitPassphrase?: string
  }) => Promise<OffchainKitClaimMaterialV1>
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function HeirWizard({
  principalIdentity,
  vaultMode = 'contract',
  contractIndex,
  networkLabel,
  graceEpochs,
  nudgeEpochs,
  challengeEpochs,
  downloadPrefix = 'QKeep_Heir_Recovery_Kit',
  kit,
  confirmCodeInput,
  onConfirmCodeChange,
  onKitBuilt,
  onKitCleared,
  onError,
  onBuildOffchainClaim,
}: HeirWizardProps) {
  const [mode, setMode] = useState<HeirWizardMode>('generate')
  const isOffchain = vaultMode === 'offchain'

  // Optional off-chain Kit Unlock Passphrase
  const [useKitPassphrase, setUseKitPassphrase] = useState(false)
  const [kitPassphrase, setKitPassphrase] = useState('')
  const [buildingKit, setBuildingKit] = useState(false)

  // Path 1: Generated heir account
  const [generatedSeed, setGeneratedSeed] = useState('')
  const [generatedAddress, setGeneratedAddress] = useState('')
  const [copiedGeneratedSeed, setCopiedGeneratedSeed] = useState(false)

  // Path 2: Pasted heir seed
  const [pastedSeed, setPastedSeed] = useState('')
  const [pastedSeedAddress, setPastedSeedAddress] = useState('')
  const [pastedSeedError, setPastedSeedError] = useState<string | null>(null)

  // Path 3: Pasted heir address
  const [pastedAddress, setPastedAddress] = useState('')

  async function regenerateHeir() {
    onKitCleared()
    const fresh = await generateHeirAccount()
    setGeneratedSeed(fresh.heirSeed)
    setGeneratedAddress(fresh.beneficiaryIdentity)
  }

  useEffect(() => {
    let active = true
    void generateHeirAccount().then((fresh) => {
      if (active) {
        setGeneratedSeed(fresh.heirSeed)
        setGeneratedAddress(fresh.beneficiaryIdentity)
      }
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const trimmed = pastedSeed.trim()
    if (!trimmed) {
      setPastedSeedAddress('')
      setPastedSeedError(null)
      return
    }
    let active = true
    void deriveHeirFromPastedSeed(trimmed)
      .then((derived) => {
        if (active) {
          setPastedSeedAddress(derived.beneficiaryIdentity)
          setPastedSeedError(null)
        }
      })
      .catch((err) => {
        if (active) {
          setPastedSeedAddress('')
          setPastedSeedError(err instanceof Error ? err.message : 'Invalid heir seed')
        }
      })
    return () => {
      active = false
    }
  }, [pastedSeed])

  const addressValidation = useMemo(
    () => validatePastedHeirAddress(pastedAddress, principalIdentity),
    [pastedAddress, principalIdentity],
  )

  const activeBeneficiaryIdentity =
    mode === 'generate'
      ? generatedAddress
      : mode === 'paste-seed'
        ? pastedSeedAddress
        : addressValidation.valid
          ? addressValidation.normalized
          : ''

  const activeHeirSeed =
    mode === 'generate' ? generatedSeed : mode === 'paste-seed' ? pastedSeed.trim() : undefined

  const canBuildKit = Boolean(activeBeneficiaryIdentity)

  async function handleCopySeed() {
    if (!generatedSeed) return
    await navigator.clipboard.writeText(generatedSeed)
    setCopiedGeneratedSeed(true)
    setTimeout(() => setCopiedGeneratedSeed(false), 1800)
  }

  async function handleDownloadKit() {
    onError(null)
    if (!activeBeneficiaryIdentity) {
      if (mode === 'paste-seed') {
        onError(pastedSeedError || 'Paste a valid 55-character lowercase Qubic seed for your heir.')
      } else if (mode === 'paste-address') {
        onError(
          addressValidation.error ||
            'Enter a valid 60-character uppercase Qubic address for your heir.',
        )
      } else {
        onError('Still deriving heir account — please wait a moment.')
      }
      return
    }
    if (isOffchain && useKitPassphrase && kitPassphrase.trim().length < 8) {
      onError('Kit Unlock Passphrase must be at least 8 characters (or uncheck optional passphrase).')
      return
    }

    setBuildingKit(true)
    try {
      const prelim = buildKitForHeirSelection({
        mode,
        vaultMode,
        contractIndex,
        networkLabel,
        principalIdentity,
        beneficiaryIdentity: activeBeneficiaryIdentity,
        heirSeed: activeHeirSeed,
        graceEpochs,
        nudgeEpochs,
        challengeEpochs,
      })

      let built = prelim
      if (isOffchain && onBuildOffchainClaim) {
        const offchainClaim = await onBuildOffchainClaim({
          commitHash32: prelim.commitHash32,
          salt32: prelim.salt32,
          kitPassphrase: useKitPassphrase ? kitPassphrase.trim() : undefined,
        })
        built = {
          ...buildKitForHeirSelection({
            mode,
            vaultMode: 'offchain',
            contractIndex,
            networkLabel,
            principalIdentity,
            beneficiaryIdentity: activeBeneficiaryIdentity,
            heirSeed: activeHeirSeed,
            graceEpochs,
            nudgeEpochs,
            challengeEpochs,
            salt32: prelim.salt32,
            offchainClaim,
          }),
          kitCheckTag4: computeKitCheckTag4(prelim.commitHash32, prelim.salt32),
        }
      }

      onKitBuilt(built)
      onConfirmCodeChange(built.confirmationCode)
      downloadJsonFile(
        `${downloadPrefix}_${principalIdentity.slice(0, 8)}_${built.confirmationCode}.json`,
        built.kit,
      )
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to build Heir Recovery Kit')
    } finally {
      setBuildingKit(false)
    }
  }

  return (
    <div className="space-y-2">
      <div className="text-[11px] font-medium text-slate-300">
        Who inherits this vault? (Hidden on-chain via K12 commit)
      </div>

      {/* 3 explicit plain-language paths */}
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-950 p-1 text-[10px]">
        <button
          type="button"
          onClick={() => {
            setMode('generate')
            onKitCleared()
            onError(null)
          }}
          className={`flex flex-col items-center gap-0.5 rounded-md px-1.5 py-1.5 font-medium transition ${
            mode === 'generate'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <Sparkles className="h-3 w-3" />
          <span className="leading-tight">Create for me</span>
          <span
            className={`text-[8px] ${
              mode === 'generate' ? 'text-emerald-100' : 'text-emerald-400/80'
            }`}
          >
            Recommended
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMode('paste-seed')
            onKitCleared()
            onError(null)
          }}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1.5 font-medium transition ${
            mode === 'paste-seed'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <KeyRound className="h-3 w-3" />
          <span className="leading-tight">Paste heir's seed</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setMode('paste-address')
            onKitCleared()
            onError(null)
          }}
          className={`flex flex-col items-center justify-center gap-0.5 rounded-md px-1.5 py-1.5 font-medium transition ${
            mode === 'paste-address'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <UserCheck className="h-3 w-3" />
          <span className="leading-tight">Paste address</span>
        </button>
      </div>

      {/* Path 1: Create one for me */}
      {mode === 'generate' && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold text-emerald-400">
              Fresh Heir Account (55-char seed)
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => void regenerateHeir()}
                className="flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                <span>New</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopySeed()}
                className="flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-400 hover:bg-slate-700"
              >
                {copiedGeneratedSeed ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
                <span>{copiedGeneratedSeed ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="break-all rounded-lg border border-slate-800 bg-slate-900 p-2 font-mono text-[10px] text-emerald-300">
            {generatedSeed || 'Generating...'}
          </div>
          <div className="text-[10px] text-slate-400">
            Heir address:{' '}
            <span className="break-all font-mono text-slate-200">
              {generatedAddress || 'Deriving...'}
            </span>
          </div>

          <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/40 p-2 text-[10px] text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              <strong>Write this down &amp; store safely:</strong> the downloaded kit file contains
              this seed in plaintext — <strong>this file IS the heir's account</strong>.
            </span>
          </div>
        </div>
      )}

      {/* Path 2: Paste heir's seed */}
      {mode === 'paste-seed' && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
          <label className="block text-[10px] text-slate-300">
            Paste heir's 55-character lowercase Qubic seed
          </label>
          <textarea
            rows={2}
            value={pastedSeed}
            onChange={(e) => {
              setPastedSeed(e.target.value)
              onKitCleared()
            }}
            placeholder="55 lowercase letters (a-z)"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 font-mono text-[10px] text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          {pastedSeedAddress && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-2 text-[10px]">
              <div className="font-semibold text-emerald-400">Derived heir address (confirm):</div>
              <div className="mt-0.5 break-all font-mono text-slate-200">{pastedSeedAddress}</div>
              <div className="mt-1 text-amber-300/90">
                The downloaded recovery kit will embed this heir seed in plaintext.
              </div>
            </div>
          )}
          {pastedSeedError && <div className="text-[10px] text-rose-400">{pastedSeedError}</div>}
        </div>
      )}

      {/* Path 3: Paste heir's address */}
      {mode === 'paste-address' && (
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-slate-300">Heir's 60-char Qubic address</span>
            {pastedAddress && (
              <span
                className={`font-medium ${
                  addressValidation.valid ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {addressValidation.valid ? 'Valid Checksum' : 'Invalid Address'}
              </span>
            )}
          </div>
          <input
            type="text"
            value={pastedAddress}
            onChange={(e) => {
              setPastedAddress(e.target.value.toUpperCase())
              onKitCleared()
            }}
            placeholder="60-char uppercase Qubic ID (A-Z)"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          {addressValidation.error && (
            <div className="text-[10px] text-rose-400">{addressValidation.error}</div>
          )}
          <div className="text-[10px] text-slate-400">
            Kit contains no seed — your heir proves ownership by signing with their own wallet at
            claim time.
          </div>
        </div>
      )}

      {isOffchain && (
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2.5 text-[10px]">
          <div className="text-slate-400">
            Off-chain kits carry wrapped vault claim authority. Store bearer kits in a safe/will, or
            add a separate Unlock Passphrase below.
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 font-medium text-emerald-300">
            <input
              type="checkbox"
              checked={useKitPassphrase}
              onChange={(e) => {
                setUseKitPassphrase(e.target.checked)
                onKitCleared()
              }}
              className="accent-emerald-500"
            />
            <Lock className="h-3 w-3" />
            <span>Protect kit with separate Unlock Passphrase (Argon2id)</span>
          </label>
          {useKitPassphrase && (
            <input
              type="password"
              value={kitPassphrase}
              onChange={(e) => {
                setKitPassphrase(e.target.value)
                onKitCleared()
              }}
              placeholder="Kit Unlock Passphrase (min 8 chars — deliver separately to heir)"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          )}
        </div>
      )}

      {/* Mandatory Heir Recovery Kit Download & Confirmation Gate */}
      <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-slate-950/80 p-2.5">
        <button
          type="button"
          disabled={!canBuildKit || buildingKit}
          onClick={() => void handleDownloadKit()}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-800 py-2 font-semibold text-emerald-400 hover:bg-slate-700 disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" />
          <span>
            {buildingKit ? 'Encrypting & Building Kit...' : '1. Download Heir_Recovery_Kit.json'}
          </span>
        </button>

        {isOffchain && typeof chrome !== 'undefined' && chrome.runtime?.getURL && (
          <a
            href={chrome.runtime.getURL('QKeep_Heir_Claim_Tool.html')}
            download="QKeep_Heir_Claim_Tool.html"
            className="flex w-full items-center justify-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 py-1 text-[10px] text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
          >
            <ExternalLink className="h-3 w-3" />
            <span>Save Standalone Heir Claim Tool (.html for non-Chrome heirs)</span>
          </a>
        )}

        {kit && (
          <div className="space-y-1.5 text-[10px]">
            <div className="text-slate-400">
              K12 Commitment ({kit.kit.domainTag}):{' '}
              <span className="break-all font-mono text-emerald-300">{kit.kit.commitHashHex}</span>
            </div>
            <div className="text-slate-500">
              {isOffchain ? (
                <>
                  Salt kept off-chain • Tag{' '}
                  <span className="font-mono text-emerald-400">
                    #{kit.kit.offchainClaim?.kitCheckTagHex ?? '—'}
                  </span>
                  {kit.kit.offchainClaim?.wrapMode === 'passphrase-argon2id'
                    ? ' • Passphrase-locked'
                    : ' • Bearer kit'}
                </>
              ) : (
                <>
                  Salt stored on-chain (v0.2):{' '}
                  <span className="font-mono text-slate-400">{kit.kit.saltHex.slice(0, 16)}…</span>
                  {kit.kit.heirSeed ? ' • Includes heir seed' : ' • Address-only kit'}
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-slate-300">Kit Code:</span>
              <input
                type="text"
                value={confirmCodeInput}
                onChange={(e) => onConfirmCodeChange(e.target.value)}
                className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-xs text-emerald-300"
              />
              <span className="text-slate-500">(last 6 hex chars)</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
