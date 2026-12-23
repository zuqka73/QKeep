import { ArrowRight, Check, Copy, FileKey, Globe, KeyRound, PlusCircle, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  deriveAccountFromSeedInput,
  generateRandomQubicSeed55,
  type SeedKind,
} from '../lib/crypto/qubic-keys'
import {
  importQubicVaultFile,
  type ImportedQubicVaultAccount,
} from '../lib/keystore/qubic-net-import'
import {
  cacheSessionSeed,
  saveEncryptedKeystore,
  type KeystoreKdfType,
  type KeystorePublicMetadata,
} from '../lib/keystore/vault-keystore'
import {
  LOCAL_TESTNET_PRESET,
  MAINNET_OFFCHAIN_PRESET,
  resolveVaultMode,
  saveNetworkSettings,
  type QKeepNetworkSettings,
} from '../lib/rpc/client'

interface OnboardingViewProps {
  settings?: QKeepNetworkSettings
  onSettingsChanged?: (next: QKeepNetworkSettings) => void
  onOpenHeirClaim?: () => void
  onCompleted: (meta: KeystorePublicMetadata, sessionPassphrase: string) => void
}

type OnboardingMode = 'create' | 'raw-seed' | 'vault-file'

export function OnboardingView({
  settings,
  onSettingsChanged,
  onOpenHeirClaim,
  onCompleted,
}: OnboardingViewProps) {
  const [mode, setMode] = useState<OnboardingMode>('create')
  const [generatedSeed, setGeneratedSeed] = useState<string>(() => generateRandomQubicSeed55())
  const [generatedIdentity, setGeneratedIdentity] = useState<string>('')
  const [seedBackedUp, setSeedBackedUp] = useState(false)
  const [copiedSeed, setCopiedSeed] = useState(false)

  const [rawSeedInput, setRawSeedInput] = useState('')
  const [rawPreview, setRawPreview] = useState<{
    identity: string
    seedKind: SeedKind
  } | null>(null)
  const [rawError, setRawError] = useState<string | null>(null)

  const [vaultFileText, setVaultFileText] = useState<string>('')
  const [vaultFileName, setVaultFileName] = useState<string>('')
  const [vaultFilePassword, setVaultFilePassword] = useState<string>('')
  const [unlockedAccounts, setUnlockedAccounts] = useState<ImportedQubicVaultAccount[]>([])
  const [selectedAccountIdx, setSelectedAccountIdx] = useState<number>(0)

  const [label, setLabel] = useState('QKeep Vault Identity')
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [kdf, setKdf] = useState<KeystoreKdfType>('argon2id')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void deriveAccountFromSeedInput(generatedSeed).then((acc) => {
      if (active) setGeneratedIdentity(acc.identity)
    })
    return () => {
      active = false
    }
  }, [generatedSeed])

  useEffect(() => {
    const trimmed = rawSeedInput.trim()
    if (!trimmed) {
      setRawPreview(null)
      setRawError(null)
      return
    }
    let active = true
    void deriveAccountFromSeedInput(trimmed)
      .then((acc) => {
        if (active) {
          setRawPreview({ identity: acc.identity, seedKind: acc.seedKind })
          setRawError(null)
        }
      })
      .catch((err) => {
        if (active) {
          setRawPreview(null)
          setRawError(err instanceof Error ? err.message : 'Invalid seed')
        }
      })
    return () => {
      active = false
    }
  }, [rawSeedInput])

  async function handleCopySeed() {
    await navigator.clipboard.writeText(generatedSeed)
    setCopiedSeed(true)
    setTimeout(() => setCopiedSeed(false), 2000)
  }

  async function handleDecryptVaultFile() {
    setError(null)
    if (!vaultFileText) {
      setError('Select a Qubic.NET.Wallet or .qubic-vault JSON file first.')
      return
    }
    setBusy(true)
    try {
      const accounts = await importQubicVaultFile(vaultFileText, vaultFilePassword)
      const importable = accounts.filter((a) => !a.watchOnly && a.seed)
      if (importable.length === 0) {
        throw new Error('Vault file contains only watch-only addresses (no private seeds).')
      }
      setUnlockedAccounts(importable)
      setSelectedAccountIdx(0)
      if (importable[0]?.label) {
        setLabel(importable[0].label)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vault file decryption failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveIdentity() {
    setError(null)
    if (passphrase.length < 8) {
      setError('Choose a keystore passphrase of at least 8 characters.')
      return
    }
    if (passphrase !== confirmPassphrase) {
      setError('Passphrase confirmation does not match.')
      return
    }

    let seedToSave = ''
    if (mode === 'create') {
      if (!seedBackedUp) {
        setError('Confirm that you backed up your 55-character Qubic seed offline.')
        return
      }
      seedToSave = generatedSeed
    } else if (mode === 'raw-seed') {
      if (!rawPreview) {
        setError(rawError || 'Enter a valid 64-hex or 55-char lowercase Qubic seed.')
        return
      }
      seedToSave = rawSeedInput.trim()
    } else {
      const chosen = unlockedAccounts[selectedAccountIdx]
      if (!chosen?.seed) {
        setError('Decrypt a vault file and select an account first.')
        return
      }
      seedToSave = chosen.seed
    }

    setBusy(true)
    try {
      const meta = await saveEncryptedKeystore({
        seedInput: seedToSave,
        passphrase,
        label,
        kdf,
      })
      // Cache decrypted seed in memory-only chrome.storage.session so first-run setup
      // does not immediately re-prompt for the passphrase just entered.
      await cacheSessionSeed(seedToSave, meta.identity)
      onCompleted(meta, passphrase)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to encrypt identity keystore')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 p-4 text-xs text-slate-200">
      <div className="rounded-xl border border-emerald-500/20 bg-slate-900/90 p-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-emerald-400">
          <ShieldCheck className="h-4 w-4" />
          <span>Initialize Dedicated QKeep Identity</span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
          Your seed is encrypted locally with Argon2id + AES-256-GCM in{' '}
          <code className="text-slate-300">chrome.storage.local</code> and decrypted in memory only
          while signing.
        </p>
      </div>

      {settings && onSettingsChanged && (
        <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-900/80 p-2.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <Globe className="h-3 w-3 text-emerald-400" />
            <span>Target Network Tier</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={async () => {
                const next = { ...MAINNET_OFFCHAIN_PRESET }
                await saveNetworkSettings(next)
                onSettingsChanged(next)
              }}
              className={`rounded-lg border px-2 py-1.5 text-left transition ${
                resolveVaultMode(settings) === 'offchain'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-200'
                  : 'border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="font-semibold">Mainnet Off-Chain</div>
              <div className="text-[9px] text-emerald-400">Live today • rpc.qubic.org</div>
            </button>
            <button
              type="button"
              onClick={async () => {
                const next = { ...LOCAL_TESTNET_PRESET }
                await saveNetworkSettings(next)
                onSettingsChanged(next)
              }}
              className={`rounded-lg border px-2 py-1.5 text-left transition ${
                settings.preset === 'local-testnet' && resolveVaultMode(settings) === 'contract'
                  ? 'border-emerald-500 bg-emerald-950/40 text-emerald-200'
                  : 'border-slate-800 bg-slate-950 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="font-semibold">Local Testnet</div>
              <div className="text-[9px] text-slate-400">:50420 • SC #30</div>
            </button>
          </div>
        </div>
      )}

      {/* Mode selector */}
      <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-slate-900 p-1">
        <button
          type="button"
          onClick={() => {
            setMode('create')
            setError(null)
          }}
          className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
            mode === 'create'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <PlusCircle className="h-3.5 w-3.5" />
          <span>New Seed</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('raw-seed')
            setError(null)
          }}
          className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
            mode === 'raw-seed'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Raw Seed</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('vault-file')
            setError(null)
          }}
          className={`flex items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
            mode === 'vault-file'
              ? 'bg-emerald-600 text-white'
              : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
          }`}
        >
          <FileKey className="h-3.5 w-3.5" />
          <span>Vault File</span>
        </button>
      </div>

      {mode === 'create' && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-300">Generated 55-Char Qubic Seed</span>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setGeneratedSeed(generateRandomQubicSeed55())
                  setSeedBackedUp(false)
                }}
                className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
              >
                Regenerate
              </button>
              <button
                type="button"
                onClick={() => void handleCopySeed()}
                className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-emerald-400 hover:bg-slate-700"
              >
                {copiedSeed ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedSeed ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          <div className="break-all rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-emerald-300">
            {generatedSeed}
          </div>
          {generatedIdentity && (
            <div className="text-[10px] text-slate-400">
              Identity: <span className="break-all font-mono text-slate-300">{generatedIdentity}</span>
            </div>
          )}
          <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={seedBackedUp}
              onChange={(e) => setSeedBackedUp(e.target.checked)}
              className="accent-emerald-500"
            />
            <span>I wrote down this seed offline (never stored unencrypted).</span>
          </label>
        </div>
      )}

      {mode === 'raw-seed' && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
          <label className="block font-medium text-slate-300">
            Raw Qubic Seed (64 hex chars OR 55 lowercase letters)
          </label>
          <textarea
            rows={2}
            value={rawSeedInput}
            onChange={(e) => setRawSeedInput(e.target.value)}
            placeholder="Paste 64-hex raw subseed (0x...) or 55-char a-z Qubic seed"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
          {rawPreview && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-2 text-[10px] text-emerald-300">
              <div className="font-semibold">
                Valid {rawPreview.seedKind === 'hex64' ? '64-Hex Subseed' : '55-Char Qubic Seed'}
              </div>
              <div className="mt-0.5 break-all font-mono text-slate-200">{rawPreview.identity}</div>
            </div>
          )}
          {rawError && <p className="text-[11px] text-rose-400">{rawError}</p>}
        </div>
      )}

      {mode === 'vault-file' && (
        <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
          <div className="font-medium text-slate-300">
            Import Qubic.NET.Wallet (Argon2id / PBKDF2) or .qubic-vault
          </div>
          <input
            type="file"
            accept=".json,.vault,.qubic-vault,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              setVaultFileName(file.name)
              setUnlockedAccounts([])
              const reader = new FileReader()
              reader.onload = () => {
                setVaultFileText(typeof reader.result === 'string' ? reader.result : '')
              }
              reader.readAsText(file)
            }}
            className="block w-full text-[11px] text-slate-400 file:mr-2 file:rounded-md file:border-0 file:bg-slate-800 file:px-2.5 file:py-1 file:text-[11px] file:text-slate-200 hover:file:bg-slate-700"
          />
          {vaultFileName && (
            <div className="text-[10px] text-slate-400">Loaded: {vaultFileName}</div>
          )}
          <div className="flex gap-1.5">
            <input
              type="password"
              value={vaultFilePassword}
              onChange={(e) => setVaultFilePassword(e.target.value)}
              placeholder="Source vault file password"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={busy || !vaultFileText || !vaultFilePassword}
              onClick={() => void handleDecryptVaultFile()}
              className="rounded-lg bg-slate-800 px-3 py-1.5 font-medium text-emerald-400 hover:bg-slate-700 disabled:opacity-50"
            >
              Unlock File
            </button>
          </div>
          {unlockedAccounts.length > 0 && (
            <div className="space-y-1 pt-1">
              <label className="block text-[11px] text-slate-300">Select Account to Import</label>
              <select
                value={selectedAccountIdx}
                onChange={(e) => {
                  const idx = Number(e.target.value)
                  setSelectedAccountIdx(idx)
                  if (unlockedAccounts[idx]?.label) {
                    setLabel(unlockedAccounts[idx]!.label)
                  }
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 p-1.5 font-mono text-[11px] text-slate-200"
              >
                {unlockedAccounts.map((acc, idx) => (
                  <option key={acc.identity} value={idx}>
                    {acc.label} — {acc.identity.slice(0, 10)}...{acc.identity.slice(-6)} (
                    {acc.sourceFormat})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Keystore Encryption Passphrase */}
      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
        <div className="flex items-center justify-between">
          <span className="font-medium text-slate-300">Local Keystore Encryption</span>
          <select
            value={kdf}
            onChange={(e) => setKdf(e.target.value as KeystoreKdfType)}
            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300"
          >
            <option value="argon2id">Argon2id (32 MiB, Recommended)</option>
            <option value="pbkdf2-sha256">PBKDF2-SHA256 (600k Fallback)</option>
          </select>
        </div>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Account label"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
        />
        <input
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Extension passphrase (min 8 chars)"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
        />
        <input
          type="password"
          value={confirmPassphrase}
          onChange={(e) => setConfirmPassphrase(e.target.value)}
          placeholder="Confirm extension passphrase"
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
        />
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-2.5 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => void handleSaveIdentity()}
        className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-950/50 transition hover:bg-emerald-500 disabled:opacity-50"
      >
        {busy ? 'Deriving Key & Encrypting Seed...' : 'Encrypt & Activate QKeep Vault'}
      </button>

      {onOpenHeirClaim && (
        <button
          type="button"
          onClick={onOpenHeirClaim}
          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/80 py-2 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/40 hover:bg-slate-800"
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Claim an Inheritance (Heir Mode — No Vault Needed)</span>
          <ArrowRight className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}
