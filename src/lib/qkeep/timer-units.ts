// Timer unit conversion for the dead-man-switch timers.
// 1 Qubic epoch = 168h = 7d exactly; months/years are approximated at 30/365d.
// Epochs remain the on-chain source of truth; these helpers only shape the UI.

export type TimerUnit = 'hour' | 'day' | 'month' | 'year'

export const TIMER_UNITS: TimerUnit[] = ['hour', 'day', 'month', 'year']

export const UNIT_TO_EPOCHS: Record<TimerUnit, number> = {
  hour: 1 / 168,
  day: 1 / 7,
  month: 30 / 7,
  year: 365 / 7,
}

export function clampEpochs(value: number, min: number, max: number): number {
  if (Number.isNaN(value) || value === -Infinity) return min
  if (value === Infinity) return max
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function epochsToUnitValue(epochs: number, unit: TimerUnit): number {
  const v = epochs / UNIT_TO_EPOCHS[unit]
  // Integer display only at >=100 units; below that keep a decimal so the
  // display->epoch->display round-trip stays lossless across the whole range
  // (e.g. 52 epochs = 12.1 months, NOT "12 months" which would commit 51).
  if (v >= 100) return Math.round(v)
  if (v >= 1) return Math.round(v * 10) / 10
  return Math.round(v * 100) / 100
}

export function unitBoundaryLabel(unit: TimerUnit, epochs: number): string {
  const v = epochs / UNIT_TO_EPOCHS[unit]
  const rounded = v >= 100 ? Math.round(v) : v >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100
  return `${rounded} ${unit}${rounded === 1 ? '' : 's'}`
}
