import { extensionStorage } from '../lib/keystore/storage'
import { loadKeystoreMetadata } from '../lib/keystore/vault-keystore'
import {
  BADGE_COLORS,
  evaluateVaultDeadline,
  type BadgeUrgency,
} from '../lib/monitor/deadline'
import { VaultState } from '../lib/qkeep/constants'
import { computeIntraEpochRemainingHours } from '../lib/qkeep/offchain-state'
import { createVaultViewProvider } from '../lib/qkeep/vault-provider'
import {
  loadNetworkSettings,
  QKeepRpcClient,
  resolveVaultMode,
  type QKeepVaultMode,
} from '../lib/rpc/client'

export const QKEEP_ALARM_NAME = 'qkeep-vault-monitor'
export const MONITOR_SNAPSHOT_STORAGE_KEY = 'qkeep.monitor.snapshot.v1'
export const LAST_NOTIFICATION_KEY_STORAGE = 'qkeep.monitor.lastNotifiedKey.v1'
export const LAST_KNOWN_BALANCE_KEY_PREFIX = 'qkeep.monitor.lastBalance.v1.'

interface StoredBalanceRecordV1 {
  schemaVersion: 1
  balanceQuString: string
  /** Highest balance seen for this identity — the drain-detection baseline. */
  highWaterQuString?: string
  /** Vault nonce for which the ALRT drain latch is held (persists across polls). */
  drainLatchedForNonce?: string | null
  updatedAt: string
}

export interface CachedMonitorSnapshot {
  checkedAt: string
  vaultMode?: QKeepVaultMode
  identity: string | null
  currentEpoch: number
  currentTick: number
  endpointUsed: string
  urgency: BadgeUrgency
  badgeText: string
  headline: string
  subline: string
  error: string | null
}

async function applyActionBadge(text: string, color: string): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.action) return
  await chrome.action.setBadgeText({ text })
  await chrome.action.setBadgeBackgroundColor({ color })
}

async function maybeDispatchDesktopNotification(params: {
  notificationKey: string | null
  shouldNotify: boolean
  title: string | null
  message: string | null
}): Promise<void> {
  if (!params.shouldNotify || !params.notificationKey || !params.title || !params.message) {
    return
  }
  if (typeof chrome === 'undefined' || !chrome.notifications) return

  const lastKey = await extensionStorage.get<string>(LAST_NOTIFICATION_KEY_STORAGE)
  if (lastKey === params.notificationKey) {
    return
  }

  await extensionStorage.set(LAST_NOTIFICATION_KEY_STORAGE, params.notificationKey)
  chrome.notifications.create(`qkeep-${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: params.title,
    message: params.message,
    priority: 2,
    requireInteraction: true,
  })
}

export async function pollVaultAndSyncBadge(): Promise<CachedMonitorSnapshot> {
  const checkedAt = new Date().toISOString()
  try {
    const [keystoreMeta, settings] = await Promise.all([
      loadKeystoreMetadata(),
      loadNetworkSettings(),
    ])
    const vaultMode = resolveVaultMode(settings)

    if (!keystoreMeta) {
      await applyActionBadge('', BADGE_COLORS.inactive)
      const emptySnap: CachedMonitorSnapshot = {
        checkedAt,
        vaultMode,
        identity: null,
        currentEpoch: 0,
        currentTick: 0,
        endpointUsed: settings.primaryRpcUrl,
        urgency: 'inactive',
        badgeText: '',
        headline: 'NO IDENTITY',
        subline: 'Open QKeep to create or import a dedicated vault seed.',
        error: null,
      }
      await extensionStorage.set(MONITOR_SNAPSHOT_STORAGE_KEY, emptySnap)
      return emptySnap
    }

    const rpc = new QKeepRpcClient(settings)
    const provider = createVaultViewProvider(rpc, settings, extensionStorage)
    const viewSnap = await provider.getVaultView(keystoreMeta.identity)
    const { vault, currentEpoch, currentTick, walletBalanceQu, endpointUsed } = viewSnap

    const remainingHoursOverride =
      vaultMode === 'offchain' && vault.found && vault.state === VaultState.ALIVE
        ? computeIntraEpochRemainingHours({
            effectiveGraceDeadlineEpoch: vault.effectiveGraceDeadlineEpoch,
            currentEpoch,
            currentTick,
            currentEpochInitialTick: viewSnap.currentEpochInitialTick,
            intervals: viewSnap.intervals,
          })
        : undefined

    let evaluation = evaluateVaultDeadline({
      vault,
      currentEpoch,
      ...(remainingHoursOverride !== undefined ? { remainingHoursOverride } : {}),
    })

    // Off-chain unexpected balance-drain detector (OFFCHAIN_SPEC.md §6.1 T1 / §10.5)
    if (vaultMode === 'offchain' && vault.found) {
      const balKey = `${LAST_KNOWN_BALANCE_KEY_PREFIX}${keystoreMeta.identity}`
      const prevRec = await extensionStorage.get<StoredBalanceRecordV1>(balKey)
      const prevQu =
        prevRec?.schemaVersion === 1 ? BigInt(prevRec.balanceQuString || '0') : 0n
      const prevHigh =
        prevRec?.schemaVersion === 1 && prevRec.highWaterQuString
          ? BigInt(prevRec.highWaterQuString)
          : prevQu
      const highWater = walletBalanceQu > prevHigh ? walletBalanceQu : prevHigh
      const nonceStr = vault.vaultNonce.toString()
      // Latch semantics: once a drop is seen for this nonce, ALRT persists across polls
      // (the old code overwrote its own baseline with the drained value and self-cleared
      // to green on the next alarm). Clears when balance recovers to the high-water mark,
      // the nonce rotates, or the vault leaves ALIVE/NUDGING.
      const dropSeen =
        (vault.state === VaultState.ALIVE || vault.state === VaultState.NUDGING) &&
        highWater > 0n &&
        walletBalanceQu < highWater
      const latched = prevRec?.drainLatchedForNonce === nonceStr && dropSeen
      const drainActive = dropSeen || latched

      await extensionStorage.set<StoredBalanceRecordV1>(balKey, {
        schemaVersion: 1,
        balanceQuString: walletBalanceQu.toString(),
        highWaterQuString: drainActive ? highWater.toString() : walletBalanceQu.toString(),
        drainLatchedForNonce: drainActive ? nonceStr : null,
        updatedAt: checkedAt,
      })

      if (drainActive) {
        evaluation = {
          ...evaluation,
          urgency: 'critical',
          badgeText: 'ALRT',
          badgeColor: BADGE_COLORS.critical,
          headline: 'VAULT BALANCE DROPPED',
          subline: `Protected balance fell from ${highWater.toString()} to ${walletBalanceQu.toString()} Qu while active. Check tx history immediately.`,
          shouldNotify: true,
          notificationKey: `balance-drop:${nonceStr}:${walletBalanceQu.toString()}`,
          notificationTitle: 'CRITICAL: QKeep Vault Balance Dropped',
          notificationMessage:
            `Vault balance dropped to ${walletBalanceQu.toString()} Qu (was ${highWater.toString()} Qu) without a QKeep cancellation. If you just funded your heir or swept, this is expected — otherwise open QKeep and inspect history.`,
        }
      }
    }

    await applyActionBadge(evaluation.badgeText, evaluation.badgeColor)
    await maybeDispatchDesktopNotification({
      notificationKey: evaluation.notificationKey,
      shouldNotify: evaluation.shouldNotify,
      title: evaluation.notificationTitle,
      message: evaluation.notificationMessage,
    })

    const snap: CachedMonitorSnapshot = {
      checkedAt,
      vaultMode,
      identity: keystoreMeta.identity,
      currentEpoch,
      currentTick,
      endpointUsed,
      urgency: evaluation.urgency,
      badgeText: evaluation.badgeText,
      headline: evaluation.headline,
      subline: evaluation.subline,
      error: null,
    }
    await extensionStorage.set(MONITOR_SNAPSHOT_STORAGE_KEY, snap)
    return snap
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    const errSnap: CachedMonitorSnapshot = {
      checkedAt,
      identity: null,
      currentEpoch: 0,
      currentTick: 0,
      endpointUsed: '',
      urgency: 'inactive',
      badgeText: 'ERR',
      headline: 'RPC OFFLINE',
      subline: errMsg,
      error: errMsg,
    }
    await applyActionBadge('ERR', BADGE_COLORS.inactive)
    await extensionStorage.set(MONITOR_SNAPSHOT_STORAGE_KEY, errSnap)
    return errSnap
  }
}

function ensurePeriodicAlarm(): void {
  if (typeof chrome === 'undefined' || !chrome.alarms) return
  chrome.alarms.create(QKEEP_ALARM_NAME, {
    delayInMinutes: 1,
    periodInMinutes: 15,
  })
}

if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
  chrome.runtime.onInstalled.addListener(() => {
    ensurePeriodicAlarm()
    void pollVaultAndSyncBadge()
  })

  chrome.runtime.onStartup.addListener(() => {
    ensurePeriodicAlarm()
    void pollVaultAndSyncBadge()
  })

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === QKEEP_ALARM_NAME) {
      void pollVaultAndSyncBadge()
    }
  })

  chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, sendResponse) => {
    if (message?.type === 'QKEEP_SYNC_NOW') {
      void pollVaultAndSyncBadge().then((snap) => sendResponse({ ok: true, snapshot: snap }))
      return true
    }
    return false
  })

  chrome.notifications?.onClicked.addListener((notificationId) => {
    chrome.notifications.clear(notificationId)
    if (chrome.action?.openPopup) {
      void chrome.action.openPopup().catch(() => {
        void chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') })
      })
    } else {
      void chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') })
    }
  })
}
