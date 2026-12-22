import { extensionStorage } from '../lib/keystore/storage'
import { loadKeystoreMetadata } from '../lib/keystore/vault-keystore'
import {
  BADGE_COLORS,
  evaluateVaultDeadline,
  type BadgeUrgency,
} from '../lib/monitor/deadline'
import { loadNetworkSettings, QKeepRpcClient } from '../lib/rpc/client'

export const QKEEP_ALARM_NAME = 'qkeep-vault-monitor'
export const MONITOR_SNAPSHOT_STORAGE_KEY = 'qkeep.monitor.snapshot.v1'
export const LAST_NOTIFICATION_KEY_STORAGE = 'qkeep.monitor.lastNotifiedKey.v1'

export interface CachedMonitorSnapshot {
  checkedAt: string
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

    if (!keystoreMeta) {
      await applyActionBadge('', BADGE_COLORS.inactive)
      const emptySnap: CachedMonitorSnapshot = {
        checkedAt,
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
    const [tickSnap, vault] = await Promise.all([
      rpc.getTickSnapshot(),
      rpc.getVault(keystoreMeta.identity),
    ])

    // Also try getProtocolStats if tick-info omitted epoch (0)
    let currentEpoch = tickSnap.epoch
    if (currentEpoch === 0) {
      try {
        const stats = await rpc.getProtocolStats()
        currentEpoch = stats.currentEpoch
      } catch {
        // Keep tickSnap.epoch
      }
    }

    const evaluation = evaluateVaultDeadline({
      vault,
      currentEpoch,
    })

    await applyActionBadge(evaluation.badgeText, evaluation.badgeColor)
    await maybeDispatchDesktopNotification({
      notificationKey: evaluation.notificationKey,
      shouldNotify: evaluation.shouldNotify,
      title: evaluation.notificationTitle,
      message: evaluation.notificationMessage,
    })

    const snap: CachedMonitorSnapshot = {
      checkedAt,
      identity: keystoreMeta.identity,
      currentEpoch,
      currentTick: tickSnap.tick,
      endpointUsed: tickSnap.endpointUsed,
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
