import { describe, expect, it } from 'vitest'
import {
  TIMER_UNITS,
  UNIT_TO_EPOCHS,
  clampEpochs,
  epochsToUnitValue,
  unitBoundaryLabel,
} from '../lib/qkeep/timer-units'

describe('timer unit conversion (1 epoch = 168h = 7d)', () => {
  it('converts epoch values to human units', () => {
    expect(epochsToUnitValue(2, 'day')).toBe(14) // grace floor
    expect(epochsToUnitValue(1, 'day')).toBe(7) // nudge/challenge floor
    expect(epochsToUnitValue(4, 'day')).toBe(28)
    expect(epochsToUnitValue(26, 'month')).toBe(6.1) // 26 ep = 182d ~ 6.07 months
    expect(epochsToUnitValue(52, 'year')).toBe(1) // grace ceiling ~ 1 year
  })

  it('never renders "0" at sub-1 minimum boundaries', () => {
    // grace floor in years: 2 ep = 0.0384 y -> two-decimal display, not 0
    expect(epochsToUnitValue(2, 'year')).toBe(0.04)
    expect(epochsToUnitValue(1, 'year')).toBe(0.02)
    expect(unitBoundaryLabel('year', 2)).toBe('0.04 years')
  })

  it('pluralizes boundary labels correctly', () => {
    expect(unitBoundaryLabel('day', 4)).toBe('28 days') // 4 epochs = 28 days
    expect(unitBoundaryLabel('day', 1)).toBe('7 days') // 1 epoch = 7 days
    expect(unitBoundaryLabel('hour', 1)).toBe('168 hours')
    expect(unitBoundaryLabel('year', 52)).toBe('1 year') // 52 ep ~ 0.997 y -> rounds to 1
  })

  it('covers every advertised unit', () => {
    expect(TIMER_UNITS).toEqual(['hour', 'day', 'month', 'year'])
    for (const u of TIMER_UNITS) {
      expect(UNIT_TO_EPOCHS[u]).toBeGreaterThan(0)
    }
  })
})

describe('clampEpochs', () => {
  it('clamps to the timer bounds', () => {
    expect(clampEpochs(0.43, 2, 52)).toBe(2) // sub-floor input snaps up
    expect(clampEpochs(100, 2, 52)).toBe(52)
    expect(clampEpochs(1.6, 1, 12)).toBe(2) // rounds to nearest
    expect(clampEpochs(12.4, 1, 12)).toBe(12)
  })

  it('survives NaN / Infinity from cleared inputs', () => {
    expect(clampEpochs(NaN, 2, 52)).toBe(2)
    expect(clampEpochs(Infinity, 1, 12)).toBe(12) // isFinite guard -> min
    expect(clampEpochs(-Infinity, 1, 12)).toBe(1)
  })
})