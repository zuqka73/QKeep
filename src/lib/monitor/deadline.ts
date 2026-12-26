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
  /**
   * v0.1.4: wall-clock deadline date derived from the SAME estimate as the
   * countdown (e.g. "~Jan 6"), so date and day-count never disagree. Null for
   * inactive vaults.
   */
  deadlineDateLabel: string | null
  /** Estimated deadline as epoch ms (now + remainingHoursEstimate). Null for inactive. */
  deadlineDateMs: number | null
  /** Nerd tooltip: the epoch arithmetic behind the estimate. Null for inactive. */
  epochDetails: string | null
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
  /** Clock anchor for the date estimate (defaults to Date.now(); injectable for tests). */
  nowMs?: number
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/**
 * v0.1.4: wall-clock deadline date derived from the SAME estimate as the
 * countdown, so the date and the day-count never disagree. (The old ring
 * label used the nominal 168h/epoch and contradicted the intra-epoch-refined
 * countdown — "Ep 247 (~Jan 9)" next to "11 days" confused normal users.)
 */
function deadlineDateInfo(
  nowMs: number,
  remainingHours: number,
): { label: string; ms: number } | null {
  // MAJOR-2: guard BOTH inputs and the Date range — NaN/Infinity anywhere must
  // yield null (headline falls back to '?'), never '~NaN' or an Invalid Date.
  if (!Number.isFinite(nowMs) || !Number.isFinite(remainingHours)) return null
  const ms = nowMs + remainingHours * 3_600_000
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return null
  const month = SHORT_MONTHS[d.getUTCMonth()] ?? ''
  // MINOR-2: year suffix on long horizons (≥180d across a year boundary) so
  // "~Dec 25" can't read as *yesterday* when it means Dec 25 NEXT year.
  const showYear =
    remainingHours >= 180 * 24 && d.getUTCFullYear() !== new Date(nowMs).getUTCFullYear()
  const yearSuffix = showYear ? ` ${d.getUTCFullYear()}` : ''
  return { label: `~${month} ${d.getUTCDate()}${yearSuffix}`, ms }
}

/** Format an estimated deadline ms as "~Mon D" (UTC); null on Invalid Date. */
export function formatEstimatedUtcDate(ms: number): string | null {
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return null
  const month = SHORT_MONTHS[d.getUTCMonth()] ?? ''
  return `~${month} ${d.getUTCDate()}`
}

/** Nerd-tooltip line: the epoch arithmetic behind the human estimate. */
function epochDetailsLine(
  currentEpoch: number,
  deadlineEpoch: number,
  epochsAway: number,
  refinedHours: number,
): string {
  // MINOR-3: negative = overdue, shown explicitly instead of clamped to "0 away".
  const awayText =
    epochsAway < 0
      ? `${Math.abs(epochsAway)} epoch(s) past`
      : `${epochsAway} epoch(s) away`
  // NIT-2: only say "refined vs nominal" when refinement actually happened.
  const nominalHours = Math.abs(epochsAway) * HOURS_PER_EPOCH
  const hoursText =
    Math.round(refinedHours) === nominalHours
      ? `~${Math.round(refinedHours)}h`
      : `refined ~${Math.round(refinedHours)}h vs nominal ${nominalHours}h (${HOURS_PER_EPOCH}h/epoch)`
  return `Ep ${currentEpoch} → deadline Ep ${deadlineEpoch} · ${awayText} · ${hoursText}`
}

/**
 * Evaluates vault deadline urgency, toolbar badge text/color, and background notification triggers.
 * Thresholds per QKEEP_SPEC.md §12 & R8 brief:
 *  - Green (`#10b981`):  `> 14d` (`> 336h`) remaining in `STATE_ALIVE`
 *  - Amber (`#f59e0b`):  `72h < remaining <= 14d` (`<= 7d` / `<= 168h` triggers warning notification)
 *  - Crimson (`#e11d48`): `<= 72h`, overdue (`<= 0h`), `STATE_NUDGING`, or `STATE_CLAIMABLE`
 */
export function evaluateVaultDeadline(params: EvaluateDeadlineParams): DeadlineEvaluation {
  const { vault, currentEpoch, remainingHoursOverride, nowMs = Date.now() } = params

  // MAJOR-2: fail CLOSED on bad chain data — a non-finite override or a missing
  // epoch (currentEpoch=0 before the first RPC response) must never fall through
  // the threshold ladder to a false-green "NaNd"/"1729d" healthy badge.
  const hasValidEpoch = Number.isFinite(currentEpoch) && currentEpoch > 0
  const validOverride =
    remainingHoursOverride !== undefined && Number.isFinite(remainingHoursOverride)
      ? remainingHoursOverride
      : undefined
  if (!hasValidEpoch) {
    return {
      urgency: 'inactive',
      badgeText: '—',
      badgeColor: BADGE_COLORS.inactive,
      remainingEpochsToGrace: 0,
      remainingHoursEstimate: 0,
      remainingDaysEstimate: 0,
      headline: 'AWAITING CHAIN DATA',
      subline: 'Epoch not available yet — the dashboard will update once the RPC responds.',
      deadlineDateLabel: null,
      deadlineDateMs: null,
      epochDetails: null,
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }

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
      deadlineDateLabel: null,
      deadlineDateMs: null,
      epochDetails: null,
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }

  const remainingEpochsToGrace = vault.effectiveGraceDeadlineEpoch - currentEpoch
  const remainingHoursEstimate =
    validOverride !== undefined ? validOverride : remainingEpochsToGrace * HOURS_PER_EPOCH
  const remainingDaysEstimate = Math.max(0, Math.ceil(remainingHoursEstimate / 24))
  const nonceTag = vault.vaultNonce.toString()

  if (vault.state === VaultState.CLAIMABLE) {
    const epochsToFinalize = Math.max(0, vault.claimFinalizeEpoch - currentEpoch)
    const vetoHours = epochsToFinalize * HOURS_PER_EPOCH
    const dateInfo = deadlineDateInfo(nowMs, vetoHours)
    return {
      urgency: 'critical',
      badgeText: 'VETO',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: vetoHours,
      remainingDaysEstimate: epochsToFinalize * 7,
      headline: 'CLAIM INITIATED — VETO WINDOW OPEN',
      subline: `Send a feeless heartbeat before epoch ${vault.claimFinalizeEpoch} (${dateInfo?.label ?? '—'}) to veto claim.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      // MINOR-3: pass the RAW (possibly negative) epoch distance so overdue
      // claim windows read "N epoch(s) past" instead of a clamped "0 away".
      epochDetails: epochDetailsLine(
        currentEpoch,
        vault.claimFinalizeEpoch,
        vault.claimFinalizeEpoch - currentEpoch,
        vetoHours,
      ),
      shouldNotify: true,
      notificationKey: `claimable:${nonceTag}:${vault.claimFinalizeEpoch}`,
      notificationTitle: 'URGENT: QKeep Inheritance Claim Initiated!',
      notificationMessage: `An heir revealed the recovery kit for your vault. Open QKeep and click "Send Heartbeat" before epoch ${vault.claimFinalizeEpoch} to veto if you are alive.`,
    }
  }

  if (vault.state === VaultState.NUDGING) {
    const epochsToClaimOpen = Math.max(0, vault.claimOpenEpoch - currentEpoch)
    const openHours = epochsToClaimOpen * HOURS_PER_EPOCH
    const dateInfo = deadlineDateInfo(nowMs, openHours)
    return {
      urgency: 'critical',
      badgeText: 'NUDG',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: openHours,
      remainingDaysEstimate: epochsToClaimOpen * 7,
      headline: `NUDGING (${vault.nudgeCount}/3) — CHECK IN NOW`,
      subline: `Grace expired; heir claim opens at epoch ${vault.claimOpenEpoch} (${dateInfo?.label ?? '—'}).`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      // MINOR-3: raw (possibly negative) epoch distance — see CLAIMABLE above.
      epochDetails: epochDetailsLine(
        currentEpoch,
        vault.claimOpenEpoch,
        vault.claimOpenEpoch - currentEpoch,
        openHours,
      ),
      shouldNotify: true,
      notificationKey: `nudging:${nonceTag}:${vault.nudgeCount}`,
      notificationTitle: `QKeep Nudge ${vault.nudgeCount}/3: Check-in Overdue`,
      notificationMessage: `Your QKeep grace timer expired. Send a feeless heartbeat before epoch ${vault.claimOpenEpoch} to reset your vault to ALIVE.`,
    }
  }

  // STATE_ALIVE
  if (remainingHoursEstimate <= 0) {
    const dateInfo = deadlineDateInfo(nowMs, 0)
    return {
      urgency: 'critical',
      badgeText: 'DUE!',
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate: 0,
      remainingDaysEstimate: 0,
      headline: 'GRACE DEADLINE REACHED — CHECK IN NOW',
      subline:
        remainingEpochsToGrace < 0
          ? `Deadline was epoch ${vault.effectiveGraceDeadlineEpoch} (${Math.abs(remainingEpochsToGrace)} ep overdue). Send heartbeat now.`
          : `Deadline was epoch ${vault.effectiveGraceDeadlineEpoch} (${dateInfo?.label ?? 'today'}). Send heartbeat now.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      epochDetails: epochDetailsLine(currentEpoch, vault.effectiveGraceDeadlineEpoch, remainingEpochsToGrace, 0),
      shouldNotify: true,
      notificationKey: `overdue:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: 'QKeep Heartbeat Due Immediately',
      notificationMessage: `Your vault reached grace epoch ${vault.effectiveGraceDeadlineEpoch}. Send a one-click feeless heartbeat now.`,
    }
  }

  if (remainingHoursEstimate <= 72) {
    const hoursRounded = Math.max(1, Math.round(remainingHoursEstimate))
    const dateInfo = deadlineDateInfo(nowMs, remainingHoursEstimate)
    return {
      urgency: 'critical',
      badgeText: `${hoursRounded}h`,
      badgeColor: BADGE_COLORS.critical,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `${hoursRounded}h UNTIL GRACE EXPIRY (${dateInfo?.label ?? '?'})`,
      subline: `Deadline ${dateInfo?.label ?? 'imminent'} (epoch ${vault.effectiveGraceDeadlineEpoch}). One-click heartbeat resets timer.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      epochDetails: epochDetailsLine(currentEpoch, vault.effectiveGraceDeadlineEpoch, remainingEpochsToGrace, remainingHoursEstimate),
      shouldNotify: true,
      notificationKey: `critical-72h:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: `QKeep Urgent: ≤72h Until Vault Grace Deadline`,
      notificationMessage: `Approximately ${hoursRounded} hours remain before epoch ${vault.effectiveGraceDeadlineEpoch}. Click to send a feeless heartbeat.`,
    }
  }

  if (remainingHoursEstimate <= 7 * 24) {
    const dateInfo = deadlineDateInfo(nowMs, remainingHoursEstimate)
    return {
      urgency: 'warning',
      badgeText: `${remainingDaysEstimate}d`,
      badgeColor: BADGE_COLORS.warning,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `~${remainingDaysEstimate} DAYS LEFT — COVERED UNTIL ${dateInfo?.label ?? '?'}`,
      subline: `Grace deadline ${dateInfo?.label ?? 'soon'} (epoch ${vault.effectiveGraceDeadlineEpoch}). One-click heartbeat extends.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      epochDetails: epochDetailsLine(currentEpoch, vault.effectiveGraceDeadlineEpoch, remainingEpochsToGrace, remainingHoursEstimate),
      shouldNotify: true,
      notificationKey: `warning-7d:${nonceTag}:${vault.effectiveGraceDeadlineEpoch}`,
      notificationTitle: 'QKeep Reminder: Heartbeat Due Within 7 Days',
      notificationMessage: `~${remainingDaysEstimate} days left until grace epoch ${vault.effectiveGraceDeadlineEpoch}. Open QKeep to check in.`,
    }
  }

  if (remainingHoursEstimate <= 14 * 24) {
    const dateInfo = deadlineDateInfo(nowMs, remainingHoursEstimate)
    return {
      urgency: 'warning',
      badgeText: `${remainingDaysEstimate}d`,
      badgeColor: BADGE_COLORS.warning,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `~${remainingDaysEstimate} DAYS LEFT — COVERED UNTIL ${dateInfo?.label ?? '?'}`,
      subline: `Grace deadline ${dateInfo?.label ?? 'soon'} (epoch ${vault.effectiveGraceDeadlineEpoch}). One-click heartbeat extends.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      epochDetails: epochDetailsLine(currentEpoch, vault.effectiveGraceDeadlineEpoch, remainingEpochsToGrace, remainingHoursEstimate),
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }

  // > 14 days (> 336 hours) -> Healthy green
  {
    const dateInfo = deadlineDateInfo(nowMs, remainingHoursEstimate)
    return {
      urgency: 'healthy',
      badgeText: `${remainingDaysEstimate}d`,
      badgeColor: BADGE_COLORS.healthy,
      remainingEpochsToGrace,
      remainingHoursEstimate,
      remainingDaysEstimate,
      headline: `ALIVE — COVERED UNTIL ${dateInfo?.label ?? '?'}`,
      subline: `Check in before ${dateInfo?.label ?? 'the deadline'} (epoch ${vault.effectiveGraceDeadlineEpoch}). Heartbeat resets the window.`,
      deadlineDateLabel: dateInfo?.label ?? null,
      deadlineDateMs: dateInfo?.ms ?? null,
      epochDetails: epochDetailsLine(currentEpoch, vault.effectiveGraceDeadlineEpoch, remainingEpochsToGrace, remainingHoursEstimate),
      shouldNotify: false,
      notificationKey: null,
      notificationTitle: null,
      notificationMessage: null,
    }
  }
}
