import { HOURS_PER_EPOCH, MIN_VAULT_DEPOSIT_QU } from './constants'

export type SetupStepId = 'password' | 'fund' | 'lock' | 'kit' | 'done'
export type SetupStepStatus = 'done' | 'current' | 'pending'

export interface SetupChecklistStep {
  id: SetupStepId
  number: number
  title: string
  subtitle: string
  status: SetupStepStatus
}

export interface SetupChecklistInput {
  hasKeystore: boolean
  walletBalanceQu: bigint | null
  hasActiveVault: boolean
  kitDownloadedAndConfirmed: boolean
}

export interface SetupChecklistState {
  isComplete: boolean
  currentStepId: SetupStepId
  completedCount: number
  totalSteps: number
  steps: SetupChecklistStep[]
}

/**
 * Pure state machine driving the first-run setup checklist before a vault exists
 * and collapsing to a "Setup complete" summary once the on-chain vault is active.
 */
export function computeSetupChecklistState(input: SetupChecklistInput): SetupChecklistState {
  const passwordDone = input.hasKeystore
  const fundedDone =
    input.hasActiveVault ||
    (input.walletBalanceQu !== null && input.walletBalanceQu >= MIN_VAULT_DEPOSIT_QU)
  const lockDone = input.hasActiveVault
  const kitDone = input.kitDownloadedAndConfirmed || input.hasActiveVault
  const allDone = input.hasActiveVault

  const rawDone: Array<{ id: SetupStepId; title: string; subtitle: string; done: boolean }> = [
    {
      id: 'password',
      title: 'Password set',
      subtitle: 'Local Argon2id keystore encrypted',
      done: passwordDone,
    },
    {
      id: 'fund',
      title: 'Fund your vault',
      subtitle: fundedDone
        ? 'Wallet has enough Qu for vault creation'
        : 'Send at least 100,000,000 Qu to your address',
      done: fundedDone,
    },
    {
      id: 'lock',
      title: 'Lock your deposit',
      subtitle: lockDone
        ? 'Vault created on-chain'
        : 'Choose heir, set timers, and create your vault',
      done: lockDone,
    },
    {
      id: 'kit',
      title: 'Heir kit saved',
      subtitle: kitDone
        ? 'Recovery kit downloaded & confirmed'
        : 'Download and verify the 6-char kit code',
      done: kitDone,
    },
    {
      id: 'done',
      title: 'Done — reminders on',
      subtitle: allDone
        ? 'Background check-in alarms active'
        : 'Automatic alarms activate once vault is live',
      done: allDone,
    },
  ]

  let assignedCurrent = false
  let currentStepId: SetupStepId = 'done'
  const steps: SetupChecklistStep[] = rawDone.map((item, idx) => {
    let status: SetupStepStatus
    if (item.done) {
      status = 'done'
    } else if (!assignedCurrent) {
      status = 'current'
      currentStepId = item.id
      assignedCurrent = true
    } else {
      status = 'pending'
    }
    return {
      id: item.id,
      number: idx + 1,
      title: item.title,
      subtitle: item.subtitle,
      status,
    }
  })

  const completedCount = steps.filter((s) => s.status === 'done').length

  return {
    isComplete: allDone,
    currentStepId,
    completedCount,
    totalSteps: steps.length,
    steps,
  }
}

/**
 * Estimates a wall-clock Date for `targetEpoch` relative to `currentEpoch`
 * assuming Qubic's ~7-day (`HOURS_PER_EPOCH = 168`) epoch cadence.
 */
export function estimateEpochDate(
  targetEpoch: number,
  currentEpoch: number,
  now: Date = new Date(),
): Date | null {
  if (!Number.isFinite(targetEpoch) || !Number.isFinite(currentEpoch)) return null
  if (targetEpoch <= 0 || currentEpoch <= 0) return null
  const deltaEpochs = targetEpoch - currentEpoch
  const deltaMs = deltaEpochs * HOURS_PER_EPOCH * 3_600_000
  return new Date(now.getTime() + deltaMs)
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/**
 * Formats an epoch number alongside a concise human date estimate (e.g. `Ep 236 (~Jan 19)`).
 * Falls back to `Ep 236` when `currentEpoch` is unavailable.
 */
export function formatEpochWithDate(
  targetEpoch: number,
  currentEpoch: number,
  now: Date = new Date(),
): string {
  if (targetEpoch <= 0) return '—'
  const est = estimateEpochDate(targetEpoch, currentEpoch, now)
  if (!est) return `Ep ${targetEpoch}`
  const month = SHORT_MONTHS[est.getUTCMonth()] ?? ''
  const day = est.getUTCDate()
  return `Ep ${targetEpoch} (~${month} ${day})`
}
