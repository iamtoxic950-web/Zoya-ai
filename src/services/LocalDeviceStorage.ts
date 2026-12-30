import { ZoyaNativeBridge, isNativeAndroid } from './ZoyaNativeBridge';

const DEVICE_ID_KEY = 'zoya_local_device_id';
let syncTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Generates or retrieves a stable per-device local ID.
 * Used purely locally so each user/device stays completely isolated with zero login.
 */
export function getLocalDeviceId(): string {
  try {
    let existing = localStorage.getItem(DEVICE_ID_KEY);
    if (!existing) {
      const randomPart =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
          : Math.random().toString(36).slice(2, 14);
      existing = `device_${randomPart}`;
      localStorage.setItem(DEVICE_ID_KEY, existing);
    }
    return existing;
  } catch {
    return 'device_local';
  }
}

export interface LocalBackupPayload {
  version: number;
  exportDate: string;
  deviceId: string;
  memories?: any[];
  conversations?: any[];
  reminders?: any[];
  settings?: Record<string, any>;
}

/**
 * Collects all local Zoya data stored on this device.
 */
export function collectLocalBackup(): LocalBackupPayload {
  const safeParse = (key: string, fallback: any) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };

  return {
    version: 1,
    exportDate: new Date().toISOString(),
    deviceId: getLocalDeviceId(),
    memories: safeParse('zoya_neural_memories_v2', []),
    conversations: safeParse('zoya_chat_history_v2', []),
    reminders: safeParse('zoya_reminders_v2', []),
    settings: safeParse('zoya_settings_v3', {})
  };
}

/**
 * Mirrors localStorage data to app-private Android storage (filesDir) on a debounced timer
 * so user memories survive WebView cache clears without colliding with other users.
 */
export function scheduleNativeBackupSync(): void {
  if (!isNativeAndroid()) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    try {
      const payload = JSON.stringify(collectLocalBackup());
      ZoyaNativeBridge.saveLocalData({ data: payload }).catch(() => {});
    } catch {
      // Ignore storage write errors silently
    }
  }, 600);
}

/**
 * Restores local backup from native Android app-private storage if localStorage is empty.
 */
export async function hydrateFromNativeStorageIfEmpty(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const hasExisting =
      Boolean(localStorage.getItem('zoya_neural_memories_v2')) ||
      Boolean(localStorage.getItem('zoya_chat_history_v2')) ||
      Boolean(localStorage.getItem('zoya_reminders_v2'));
    if (hasExisting) return false;

    const res = await ZoyaNativeBridge.loadLocalData();
    if (!res?.data) return false;

    const parsed = JSON.parse(res.data) as LocalBackupPayload;
    if (Array.isArray(parsed.memories)) {
      localStorage.setItem('zoya_neural_memories_v2', JSON.stringify(parsed.memories));
    }
    if (Array.isArray(parsed.conversations)) {
      localStorage.setItem('zoya_chat_history_v2', JSON.stringify(parsed.conversations));
    }
    if (Array.isArray(parsed.reminders)) {
      localStorage.setItem('zoya_reminders_v2', JSON.stringify(parsed.reminders));
    }
    if (parsed.settings && typeof parsed.settings === 'object') {
      localStorage.setItem('zoya_settings_v3', JSON.stringify(parsed.settings));
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Imports a user-selected JSON backup directly into local device storage.
 */
export function applyLocalBackup(jsonText: string): {
  success: boolean;
  message: string;
  counts: { memories: number; conversations: number; reminders: number };
} {
  try {
    const parsed = JSON.parse(jsonText) as LocalBackupPayload;
    if (!parsed || typeof parsed !== 'object') {
      return {
        success: false,
        message: 'Invalid backup file format.',
        counts: { memories: 0, conversations: 0, reminders: 0 }
      };
    }

    const memories = Array.isArray(parsed.memories) ? parsed.memories : [];
    const conversations = Array.isArray(parsed.conversations) ? parsed.conversations : [];
    const reminders = Array.isArray(parsed.reminders) ? parsed.reminders : [];

    if (memories.length > 0 || Array.isArray(parsed.memories)) {
      localStorage.setItem('zoya_neural_memories_v2', JSON.stringify(memories));
    }
    if (conversations.length > 0 || Array.isArray(parsed.conversations)) {
      localStorage.setItem('zoya_chat_history_v2', JSON.stringify(conversations));
    }
    if (reminders.length > 0 || Array.isArray(parsed.reminders)) {
      localStorage.setItem('zoya_reminders_v2', JSON.stringify(reminders));
    }
    if (parsed.settings && typeof parsed.settings === 'object' && Object.keys(parsed.settings).length > 0) {
      localStorage.setItem('zoya_settings_v3', JSON.stringify(parsed.settings));
    }

    scheduleNativeBackupSync();
    return {
      success: true,
      message: `Imported ${memories.length} memories, ${conversations.length} chats, ${reminders.length} reminders.`,
      counts: {
        memories: memories.length,
        conversations: conversations.length,
        reminders: reminders.length
      }
    };
  } catch {
    return {
      success: false,
      message: 'Could not read backup JSON file.',
      counts: { memories: 0, conversations: 0, reminders: 0 }
    };
  }
}
