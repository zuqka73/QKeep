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