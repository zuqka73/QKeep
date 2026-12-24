// QKeep contract index defaults:
// - 30 on local AIO Qubic testnet (proven in ~/qkeep/TESTING.md & scripts/e2e-onchain.mjs)
// - Overridable via VITE_QKEEP_CONTRACT_INDEX env flag or runtime Settings
const envContractIdx = Number(
  (typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_QKEEP_CONTRACT_INDEX) ??
    '',
)

export const DEFAULT_QKEEP_CONTRACT_INDEX =
  Number.isSafeInteger(envContractIdx) && envContractIdx > 0 ? envContractIdx : 30

export const QUTIL_CONTRACT_INDEX = 4
export const QUTIL_PROC_BURN_FOR_CONTRACT = 8

// Protocol deposit & timer bounds (mirrored from ~/qkeep/QKeep.h)
export const QKEEP_MAX_VAULTS = 16_384
export const MIN_VAULT_DEPOSIT_QU = 100_000_000n

// SC-enforced custody is hidden from the UI until the contract goes live
// (vote). While hidden, stale saved settings must never resolve to contract
// mode — loadNetworkSettings forces off-chain in that window.
export const SHOW_SC_CUSTODY_MODE = false
export const QK_CAP_EARLY = 10_000_000_000n
export const QK_CAP_GROWTH = 100_000_000_000n
export const CAP_UNCAPPED_QU = 1_000_000_000_000_000n

export const QKEEP_MAX_EPOCH = 9999
export const MIN_GRACE_EPOCHS = 2
export const MAX_GRACE_EPOCHS = 52
export const MIN_NUDGE_EPOCHS = 1
export const MAX_NUDGE_EPOCHS = 12
export const MIN_CHALLENGE_EPOCHS = 1
export const MAX_CHALLENGE_EPOCHS = 12
export const MAX_VACATION_EPOCHS = 26
export const QKEEP_MAX_NUDGES = 3
export const NUDGE_MIN_TICK_SPACING = 175_000

export const DEFAULT_GRACE_EPOCHS = 4
export const DEFAULT_NUDGE_EPOCHS = 2
export const DEFAULT_CHALLENGE_EPOCHS = 2

export const QK_CLAIM_ONLY_FEE_BPS = 25n
export const QKEEP_BPS_DENOMINATOR = 10_000n
export const QKEEP_OC_MAGIC = 0x52504b51 // "QKPR"

// Approx Qubic epoch duration (~7 days = 168 hours) for countdown display
export const HOURS_PER_EPOCH = 168

/**
 * Human-friendly duration for epoch deltas — users think in days/months,
 * not epochs. Keeps the epoch number as secondary detail in messages.
 */
export function formatEpochsAsDuration(epochs: number): string {
  const hours = Math.max(0, epochs) * HOURS_PER_EPOCH
  if (hours < 48) return `~${Math.max(1, Math.round(hours))} hours`
  const days = hours / 24
  if (days < 14) return `~${Math.round(days)} days`
  const weeks = days / 7
  if (weeks < 8) return `~${Math.round(weeks)} weeks`
  const months = days / 30
  if (months < 12) return `~${Math.round(months)} months`
  return `~${(days / 365).toFixed(1)} years`
}

// Vault lifecycle states (QKeep.h lines 43-48)
export const VaultState = {
  EMPTY: 0,
  ALIVE: 1,
  NUDGING: 2,
  CLAIMABLE: 3,
  CLAIMED: 4,
  VETOED_RESET: 5,
} as const

export type VaultStateCode = (typeof VaultState)[keyof typeof VaultState]

export const VAULT_STATE_LABELS: Record<number, string> = {
  [VaultState.EMPTY]: 'EMPTY',
  [VaultState.ALIVE]: 'ALIVE',
  [VaultState.NUDGING]: 'NUDGING',
  [VaultState.CLAIMABLE]: 'CLAIMABLE',
  [VaultState.CLAIMED]: 'CLAIMED',
  [VaultState.VETOED_RESET]: 'VETOED / RESET',
}

// Registered PUBLIC_PROCEDURE IDs (QKeep.h lines 1390-1398)
export const QKeepProcedureId = {
  createVault: 1,
  deposit: 2,
  heartbeat: 3,
  extendGrace: 4,
  updateBeneficiary: 5,
  triggerNudge: 6,
  initiateClaim: 7,
  finalizeClaim: 8,
  cancelAndWithdraw: 9,
} as const

export type QKeepProcedureName = keyof typeof QKeepProcedureId

// QPI contract lifecycle hook (auto-executed by qubic/core at constructionEpoch, not a user tx inputType)
export const QKEEP_SYSTEM_HOOK_INITIALIZE = 'INITIALIZE' as const

// Registered PUBLIC_FUNCTION IDs (QKeep.h lines 1400-1403)
export const QKeepFunctionId = {
  getVault: 1,
  getVaultContactBlobs: 2,
  getProtocolStats: 3,
  getHeirCommitment: 4,
} as const

// Status codes (QKeep.h lines 59-71)
export const QKeepStatusCode = {
  QK_OK: 0,
  QK_ERR_VAULT_EXISTS: 1,
  QK_ERR_VAULT_NOT_FOUND: 2,
  QK_ERR_NOT_PRINCIPAL: 3,
  QK_ERR_INVALID_STATE: 4,
  QK_ERR_INVALID_PARAMS: 5,
  QK_ERR_BELOW_MIN_DEPOSIT: 6,
  QK_ERR_EXCEEDS_DEPOSIT_CAP: 7,
  QK_ERR_TOO_EARLY: 8,
  QK_ERR_MAX_NUDGES_REACHED: 9,
  QK_ERR_COMMIT_MISMATCH: 10,
  QK_ERR_STORAGE_FULL: 11,
  QK_ERR_UNEXPECTED_REWARD: 12,
} as const

export const QKEEP_STATUS_MESSAGES: Record<number, { name: string; description: string }> = {
  0: { name: 'QK_OK', description: 'Procedure succeeded.' },
  1: { name: 'QK_ERR_VAULT_EXISTS', description: 'An active vault already exists for this principal.' },
  2: { name: 'QK_ERR_VAULT_NOT_FOUND', description: 'No vault exists for the requested principal.' },
  3: { name: 'QK_ERR_NOT_PRINCIPAL', description: 'Only the vault principal may invoke this procedure.' },
  4: { name: 'QK_ERR_INVALID_STATE', description: 'Vault is not in a valid state for this action.' },
  5: { name: 'QK_ERR_INVALID_PARAMS', description: 'Invalid timer bounds, cipher length, or commitment.' },
  6: {
    name: 'QK_ERR_BELOW_MIN_DEPOSIT',
    description: 'Initial deposit must be at least 100,000,000 Qu.',
  },
  7: {
    name: 'QK_ERR_EXCEEDS_DEPOSIT_CAP',
    description: 'Deposit exceeds the current phased per-vault safety cap.',
  },
  8: { name: 'QK_ERR_TOO_EARLY', description: 'Required epoch or tick spacing deadline not yet reached.' },
  9: { name: 'QK_ERR_MAX_NUDGES_REACHED', description: 'Maximum 3 OC nudges already emitted.' },
  10: {
    name: 'QK_ERR_COMMIT_MISMATCH',
    description: 'Revealed (principal, heir, salt) does not match on-chain K12 commitment.',
  },
  11: { name: 'QK_ERR_STORAGE_FULL', description: 'Contract HashMap capacity (16,384 vaults) is full.' },
  12: { name: 'QK_ERR_UNEXPECTED_REWARD', description: 'Unexpected non-zero invocation reward.' },
}

export function formatQu(amountQu: bigint): string {
  const sign = amountQu < 0n ? '-' : ''
  const abs = amountQu < 0n ? -amountQu : amountQu
  return `${sign}${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} Qu`
}
