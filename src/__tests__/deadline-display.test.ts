/**
 * QKeep v0.1.4 — deadline display: date-first UX + estimate consistency.
 *
 * Regression anchor for the "11 days after heartbeat, should be 14?" confusion:
 * the date label and the day-count must derive from the SAME estimate
 * (remainingHoursEstimate), so they can never disagree like the old
 * nominal-168h ring label did against the intra-epoch-refined countdown.
 */
import { describe, expect, it } from 'vitest'
import { evaluateVaultDeadline } from '../lib/monitor/deadline'
import { type DecodedVaultView } from '../lib/qkeep/codec'
import { VaultState } from '../lib/qkeep/constants'

// Minimal fixture: evaluateVaultDeadline only reads these fields.
function aliveVault(overrides: Partial<Record<string, unknown>> = {}): DecodedVaultView {
  return {
    found: true,
    state: VaultState.ALIVE,
    effectiveGraceDeadlineEpoch: 247,
    vaultNonce: 1n,
    claimFinalizeEpoch: 0,
    claimOpenEpoch: 0,
    nudgeCount: 0,
    ...overrides,
  } as unknown as DecodedVaultView
}

const NOW_MS = Date.UTC(2026, 11, 26, 21, 0, 0) // Dec 26 2026 21:00 UTC
const CURRENT_EPOCH = 245

describe('evaluateVaultDeadline — v0.1.4 date-first display', () => {
  it('healthy: date label + ms derive from the same estimate as the countdown', () => {
    // 3 epochs × 168h = 504h > 336h boundary → healthy green
    const r = evaluateVaultDeadline({
      vault: aliveVault({ effectiveGraceDeadlineEpoch: 248 }),
      currentEpoch: CURRENT_EPOCH,
      nowMs: NOW_MS,
    })
    expect(r.urgency).toBe('healthy')
    expect(r.remainingHoursEstimate).toBe(504)
    expect(r.deadlineDateMs).toBe(NOW_MS + 504 * 3_600_000)
    expect(r.deadlineDateLabel).toMatch(/^~[A-Z][a-z]{2} \d{1,2}$/)
    // Date and headline agree: label appears in the headline
    expect(r.headline).toContain('ALIVE — COVERED UNTIL')
    expect(r.headline).toContain(r.deadlineDateLabel as string)
    expect(r.epochDetails).toContain('Ep 245 → deadline Ep 248')
  })

  it('the 11-days scenario: intra-epoch override keeps date and day-count consistent', () => {
    // Sazan's real case: deadline Ep 247, ~69% through Ep 245 → refined ~264h (11d)
    const refinedHours = 264
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: refinedHours,
      nowMs: NOW_MS,
    })
    expect(r.remainingDaysEstimate).toBe(11)
    // The date comes from the SAME refined estimate — not the nominal 14d:
    expect(r.deadlineDateMs).toBe(NOW_MS + refinedHours * 3_600_000)
    const daysFromNow = (r.deadlineDateMs as number - NOW_MS) / 86_400_000
    expect(Math.round(daysFromNow)).toBe(11)
    expect(r.headline).toContain('COVERED UNTIL')
    expect(r.headline).toContain(r.deadlineDateLabel as string)
  })

  it('inactive vault: all date fields null', () => {
    const r = evaluateVaultDeadline({ vault: null, currentEpoch: CURRENT_EPOCH, nowMs: NOW_MS })
    expect(r.urgency).toBe('inactive')
    expect(r.deadlineDateLabel).toBeNull()
    expect(r.deadlineDateMs).toBeNull()
    expect(r.epochDetails).toBeNull()
  })

  it('DUE!: deadline-reached headline + today label', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: 247,
      remainingHoursOverride: 0,
      nowMs: NOW_MS,
    })
    expect(r.badgeText).toBe('DUE!')
    expect(r.headline).toContain('GRACE DEADLINE REACHED')
    expect(r.deadlineDateMs).toBe(NOW_MS)
  })

  it('critical ≤72h: hours badge + date in headline', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 48,
      nowMs: NOW_MS,
    })
    expect(r.urgency).toBe('critical')
    expect(r.badgeText).toBe('48h')
    expect(r.headline).toContain('(~')
    expect(r.deadlineDateMs).toBe(NOW_MS + 48 * 3_600_000)
  })

  it('warning ≤7d: date-first headline, notification fires', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 100,
      nowMs: NOW_MS,
    })
    expect(r.urgency).toBe('warning')
    expect(r.shouldNotify).toBe(true)
    expect(r.headline).toMatch(/DAYS LEFT — COVERED UNTIL ~/)
  })

  it('warning ≤14d (no override needed): quiet, date-first', () => {
    // 200h ≈ 8.3d → warning band, no notification
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 200,
      nowMs: NOW_MS,
    })
    expect(r.urgency).toBe('warning')
    expect(r.shouldNotify).toBe(false)
    expect(r.headline).toContain('COVERED UNTIL')
  })

  it('CLAIMABLE: veto window subline carries the date', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.CLAIMABLE, claimFinalizeEpoch: 246 }),
      currentEpoch: CURRENT_EPOCH,
      nowMs: NOW_MS,
    })
    expect(r.badgeText).toBe('VETO')
    expect(r.subline).toMatch(/\(~[A-Z][a-z]{2} \d{1,2}\)/)
    expect(r.deadlineDateMs).toBe(NOW_MS + 168 * 3_600_000) // 1 epoch to finalize
  })

  it('NUDGING: claim-open subline carries the date', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.NUDGING, claimOpenEpoch: 246, nudgeCount: 2 }),
      currentEpoch: CURRENT_EPOCH,
      nowMs: NOW_MS,
    })
    expect(r.badgeText).toBe('NUDG')
    expect(r.subline).toMatch(/\(~[A-Z][a-z]{2} \d{1,2}\)/)
  })

  it('deterministic: same nowMs → same label/ms', () => {
    const a = evaluateVaultDeadline({ vault: aliveVault(), currentEpoch: CURRENT_EPOCH, nowMs: NOW_MS })
    const b = evaluateVaultDeadline({ vault: aliveVault(), currentEpoch: CURRENT_EPOCH, nowMs: NOW_MS })
    expect(a.deadlineDateLabel).toBe(b.deadlineDateLabel)
    expect(a.deadlineDateMs).toBe(b.deadlineDateMs)
  })
})

describe('v0.1.4 review-fix regressions (MAJOR-1/2/3, MINOR-2/3/4)', () => {
  it('MAJOR-1: ≤72h headline has NO double tilde', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 48,
      nowMs: NOW_MS,
    })
    expect(r.headline).toBe('48h UNTIL GRACE EXPIRY (~Dec 28)')
    expect(r.headline).not.toContain('~~')
  })

  it('MINOR-4: exact date strings across every branch (year boundary Dec 26 → Jan)', () => {
    // NOW_MS = Dec 26 2026 21:00 UTC. Overrides chosen to hit each branch.
    const cases: Array<[number, string]> = [
      [0, '~Dec 26'], // DUE!
      [48, '~Dec 28'], // ≤72h critical
      [100, '~Dec 31'], // ≤7d warning (Dec 26 21:00 + 4d4h = Dec 31 01:00)
      [200, '~Jan 4'], // ≤14d warning (Dec 26 21:00 + 8d8h = Jan 4 05:00)
      [264, '~Jan 6'], // the 11-day scenario
      [336, '~Jan 9'], // ≤14d boundary
      [504, '~Jan 16'], // healthy 3 epochs (NIT-3 correction: Jan 16, not Jan 20)
    ]
    for (const [hours, expected] of cases) {
      const r = evaluateVaultDeadline({
        vault: aliveVault(),
        currentEpoch: CURRENT_EPOCH,
        remainingHoursOverride: hours,
        nowMs: NOW_MS,
      })
      expect(r.deadlineDateLabel, `hours=${hours}`).toBe(expected)
    }
  })

  it('MINOR-2: year suffix only on ≥180d horizons crossing a year boundary', () => {
    const long = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 364 * 24,
      nowMs: NOW_MS,
    })
    expect(long.deadlineDateLabel).toBe('~Dec 25 2027')
    // Short horizon keeps the compact form even across the boundary:
    const short = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 11 * 24,
      nowMs: NOW_MS,
    })
    expect(short.deadlineDateLabel).toBe('~Jan 6')
  })

  it('MAJOR-2: non-finite overrides fall back to nominal — never NaNd/Infinityd', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const r = evaluateVaultDeadline({
        vault: aliveVault(),
        currentEpoch: CURRENT_EPOCH,
        remainingHoursOverride: bad,
        nowMs: NOW_MS,
      })
      expect(r.badgeText).not.toContain('NaN')
      expect(r.badgeText).not.toContain('Infinity')
      expect(Number.isNaN(r.remainingDaysEstimate)).toBe(false)
      expect(r.remainingHoursEstimate).toBe(336) // nominal 2 epochs × 168h
    }
  })

  it('MAJOR-2: currentEpoch=0 → AWAITING CHAIN DATA, not false-green 1729d', () => {
    const r = evaluateVaultDeadline({ vault: aliveVault(), currentEpoch: 0, nowMs: NOW_MS })
    expect(r.headline).toBe('AWAITING CHAIN DATA')
    expect(r.badgeText).toBe('—')
    expect(r.urgency).toBe('inactive')
    expect(r.deadlineDateLabel).toBeNull()
    expect(r.deadlineDateMs).toBeNull()
  })

  it('MAJOR-2: NaN nowMs → null date fields, headline falls back to ? (no crash)', () => {
    const r = evaluateVaultDeadline({ vault: aliveVault(), currentEpoch: CURRENT_EPOCH, nowMs: NaN })
    expect(r.deadlineDateLabel).toBeNull()
    expect(r.deadlineDateMs).toBeNull()
    expect(r.headline).toContain('?')
  })

  it('MINOR-3: overdue DUE! says "past"/"overdue", not a clamped 0', () => {
    const r = evaluateVaultDeadline({
      vault: aliveVault({ effectiveGraceDeadlineEpoch: 247 }),
      currentEpoch: 248,
      nowMs: NOW_MS,
    })
    expect(r.badgeText).toBe('DUE!')
    expect(r.epochDetails).toContain('1 epoch(s) past')
    expect(r.subline).toContain('1 ep overdue')
  })

  it('MINOR-3: overdue CLAIMABLE/NUDGING windows read "past"', () => {
    const c = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.CLAIMABLE, claimFinalizeEpoch: 244 }),
      currentEpoch: 245,
      nowMs: NOW_MS,
    })
    expect(c.badgeText).toBe('VETO')
    expect(c.epochDetails).toContain('1 epoch(s) past')
    const n = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.NUDGING, claimOpenEpoch: 244, nudgeCount: 3 }),
      currentEpoch: 245,
      nowMs: NOW_MS,
    })
    expect(n.badgeText).toBe('NUDG')
    expect(n.epochDetails).toContain('1 epoch(s) past')
  })

  it('MINOR-4: V1 invariant holds on EVERY active branch (date == now + returned hours)', () => {
    for (const hours of [0, 48, 100, 200, 264, 336, 504]) {
      const r = evaluateVaultDeadline({
        vault: aliveVault(),
        currentEpoch: CURRENT_EPOCH,
        remainingHoursOverride: hours,
        nowMs: NOW_MS,
      })
      expect(r.deadlineDateMs, `hours=${hours}`).toBe(NOW_MS + r.remainingHoursEstimate * 3_600_000)
    }
    const c = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.CLAIMABLE, claimFinalizeEpoch: 246 }),
      currentEpoch: CURRENT_EPOCH,
      nowMs: NOW_MS,
    })
    expect(c.deadlineDateMs).toBe(NOW_MS + c.remainingHoursEstimate * 3_600_000)
    const n = evaluateVaultDeadline({
      vault: aliveVault({ state: VaultState.NUDGING, claimOpenEpoch: 246 }),
      currentEpoch: CURRENT_EPOCH,
      nowMs: NOW_MS,
    })
    expect(n.deadlineDateMs).toBe(NOW_MS + n.remainingHoursEstimate * 3_600_000)
  })

  it('MINOR-4: other inactive states return null date fields', () => {
    for (const state of [VaultState.EMPTY, VaultState.CLAIMED, VaultState.VETOED_RESET]) {
      const r = evaluateVaultDeadline({
        vault: aliveVault({ state }),
        currentEpoch: CURRENT_EPOCH,
        nowMs: NOW_MS,
      })
      expect(r.urgency).toBe('inactive')
      expect(r.deadlineDateLabel).toBeNull()
      expect(r.deadlineDateMs).toBeNull()
      expect(r.epochDetails).toBeNull()
    }
  })

  it('V4 regression: notification semantics unchanged across thresholds', () => {
    const notify = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 100,
      nowMs: NOW_MS,
    })
    const quiet = evaluateVaultDeadline({
      vault: aliveVault(),
      currentEpoch: CURRENT_EPOCH,
      remainingHoursOverride: 200,
      nowMs: NOW_MS,
    })
    expect(notify.shouldNotify).toBe(true)
    expect(notify.notificationKey).toContain('warning-7d')
    expect(quiet.shouldNotify).toBe(false)
    expect(quiet.notificationKey).toBeNull()
  })
})