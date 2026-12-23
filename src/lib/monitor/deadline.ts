import { type DecodedVaultView } from '../qkeep/codec'
import { HOURS_PER_EPOCH, VAULT_STATE_LABELS, VaultState } from '../qkeep/constants'
import { type VaultView } from '../qkeep/offchain-types'

export type DeadlineVaultInput = DecodedVaultView | VaultView

export type BadgeUrgency = 'inactive' | 'healthy' | 'warning' | 'critical'

export const BADGE_COLORS: Record<BadgeUrgency, string> = {
  inactive: '#64748b', // slate-500
  healthy: '#10b981', // emerald-500 (> 14d)
  warning: '#f59e0b', // amber-500 (<= 14d / <= 7d)
  critical: '#e11d48', // crimson / rose-600 (<= 72h, NUDGING, or CLAIMABLE)
}

export interface DeadlineEvaluation {
  urgency: BadgeUrgency
  badgeText: string
  badgeColor: string
  remainingEpochsToGrace: number
  remainingHoursEstimate: number
  remainingDaysEstimate: number
  headline: string
  subline: string
  shouldNotify: boolean
  notificationKey: string | null
  notificationTitle: string | null
  notificationMessage: string | null
}

export interface EvaluateDeadlineParams {
  vault: DeadlineVaultInput | null
  currentEpoch: number
  /**
   * Optional explicit remaining hours override (e.g. from fine-grained intra-epoch tick progress
   * or deterministic unit tests). Defaults to `(effectiveGraceDeadlineEpoch - currentEpoch) * 168`.
   */
  remainingHoursOverride?: number
}

/**
 * Evaluates vault deadline urgency, toolbar badge text/color, and background notification triggers.
 * Thresholds per QKEEP_SPEC.md §12 & R8 brief:
 *  - Green (`#10b981`):  `> 14d` (`> 336h`) remaining in `STATE_ALIVE`
 *  - Amber (`#f59e0b`):  `72h < remaining <= 14d` (`<= 7d` / `<= 168h` triggers warning notification)
 *  - Crimson (`#e11d48`): `<= 72h`, overdue (`<= 0h`), `STATE_NUDGING`, or `STATE_CLAIMABLE`
 */
export function evaluateVaultDeadline(params: EvaluateDeadlineParams): DeadlineEvaluation {
  const { vault, currentEpoch, remainingHoursOverride } = params

  if (
    !vault ||
    !vault.found ||
    vault.state === VaultState.EMPTY ||
    vault.state === VaultState.CLAIMED ||
    vault.state === VaultState.VETOED_RESET
  ) {
    const label = vault?.found ? (VAULT_STATE_LABELS[vault.state] ?? 'INACTIVE') : 'NO VAULT'
    return {
      urgency: 'inactive',
      badgeText: '',
      badgeColor: BADGE_COLORS.inactive,
      remainingEpochsToGrace: 0,
      remainingHoursEstimate: 0,
      remainingDaysEstimate: 0,
      headline: label,
      subline: 'Create a QKeep vault to enable deadline monitoring.',
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }

  const remainingEpochsToGrace = vault.effectiveGraceDeadlineEpoch - currentEpoch
  const remainingHoursEstimate =
    remainingHoursOverride !== undefined
      ? remainingHoursOverride
      : remainingEpochsToGrace * HOURS_PER_EPOCH
  const remainingDaysEstimate = Math.max(0, Math.ceil(remainingHoursEstimate / 24))
  const nonceTag = vault.vaultNonce.toString()

  if (vault.state === VaultState.CLAIMABLE) {
    const epochsToFinalize = Math.max(0, vault.claimFinalizeEpoch - currentEpoch)
    return {
      urgency: 'critical',
      badgeText: 'VETO',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: epochsToFinalize * HOURS_PER_EPOCH,
      remainingDaysEstimate: epochsToFinalize * 7,
      headline: 'CLAIM INITIATED — VETO WINDOW OPEN',
      subline: `Send a feeless heartbeat before epoch ${vault.claimFinalizeEpoch} to veto claim.`,
      shouldNotify: true,
      notificationKey: `claimable:${nonceTag}:${vault.claimFinalizeEpoch}`,
      notificationTitle: 'URGENT: QKeep Inheritance Claim Initiated!',
      notificationMessage: `An heir revealed the recovery kit for your vault. Open QKeep and click "Send Heartbeat" before epoch ${vault.claimFinalizeEpoch} to veto if you are alive.`,
    }
  }

  if (vault.state === VaultState.NUDGING) {
    const epochsToClaimOpen = Math.max(0, vault.claimOpenEpoch - currentEpoch)
    return {
      urgency: 'critical',
      badgeText: 'NUDG',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: epochsToClaimOpen * HOURS_PER_EPOCH,
      remainingDaysEstimate: epochsToClaimOpen * 7,
      headline: `NUDGING (${vault.nudgeCount}/3) — CHECK IN NOW`,
      subline: `Grace expired; heir claim opens at epoch ${vault.claimOpenEpoch}.`,
      shouldNotify: true,
      notificationKey: `nudging:${nonceTag}:${vault.nudgeCount}`,
      notificationTitle: `QKeep Nudge ${vault.nudgeCount}/3: Check-in Overdue`,
      notificationMessage: `Your QKeep grace timer expired. Send a feeless heartbeat before epoch ${vault.claimOpenEpoch} to reset your vault to ALIVE.`,
    }
  }

  // STATE_ALIVE
  if (remainingHoursEstimate <= 0) {
    return {
      urgency: 'critical',
      badgeText: 'DUE!',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: 0,
      remainingDaysEstimate: 0,
      headline: 'GRACE DEADLINE REACHED',
      subline: `Grace deadline (epoch ${vault.effectiveGraceDeadlineEpoch}) reached. Send heartbeat now.`,
      shouldNotify: true,
      notificationKey: `overdue:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: 'QKeep Heartbeat Due Immediately',
      notificationMessage: `Your vault reached grace epoch ${vault.effectiveGraceDeadlineEpoch}. Send a one-click feeless heartbeat now.`,
    }
  }

  if (remainingHoursEstimate <= 72) {
    const hoursRounded = Math.max(1, Math.round(remainingHoursEstimate))
    return {
      urgency: 'critical',
      badgeText: `${hoursRounded}h`,
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `${hoursRounded}h UNTIL GRACE EXPIRY`,
      subline: `Deadline at epoch ${vault.effectiveGraceDeadlineEpoch}. One-click heartbeat resets timer.`,
      shouldNotify: true,
      notificationKey: `critical-72h:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: `QKeep Urgent: ≤72h Until Vault Grace Deadline`,
      notificationMessage: `Approximately ${hoursRounded} hours remain before epoch ${vault.effectiveGraceDeadlineEpoch}. Click to send a feeless heartbeat.`,
    }
  }

  if (remainingHoursEstimate <= 7 * 24) {
    return {
      urgency: 'warning',
      badgeText: `${remainingDaysEstimate}d`,
      badgeColor: BADGE_COLORS.warning,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `~${remainingDaysEstimate} DAYS REMAINING`,
      subline: `Grace deadline at epoch ${vault.effectiveGraceDeadlineEpoch} (${remainingEpochsToGrace} epoch left).`,
      shouldNotify: true,
      notificationKey: `warning-7d:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: 'QKeep Reminder: Heartbeat Due Within 7 Days',
      notificationMessage: `~${remainingDaysEstimate} days left until grace epoch ${vault.effectiveGraceDeadlineEpoch}. Open QKeep to check in.`,
    }
  }

  if (remainingHoursEstimate <= 14 * 24) {
    return {
      urgency: 'warning',
      badgeText: `${remainingDaysEstimate}d`,
      badgeColor: BADGE_COLORS.warning,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `~${remainingDaysEstimate} DAYS REMAINING`,
      subline: `Grace deadline at epoch ${vault.effectiveGraceDeadlineEpoch} (${remainingEpochsToGrace} epochs left).`,
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }

  // > 14 days (> 336 hours) -> Healthy green
  return {
    urgency: 'healthy',
    badgeText: `${remainingDaysEstimate}d`,
    badgeColor: BADGE_COLORS.healthy,
    remainingEpochsToGrace,
    remainingHoursEstimate,
    remainingDaysEstimate,
    headline: `ALIVE • ~${remainingDaysEstimate} DAYS LEFT`,
    subline: `Next check-in before epoch ${vault.effectiveGraceDeadlineEpoch} (${remainingEpochsToGrace} epochs).`,
    shouldNotify: false,
    notificationKey: null,
    notificationTitle: null,
    notificationMessage: null,
  }
}
