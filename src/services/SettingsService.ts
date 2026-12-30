import { UserSettings, ZoyaPersonalityMode } from '../types';
import { scheduleNativeBackupSync } from './LocalDeviceStorage';

const SETTINGS_STORAGE_KEY = 'zoya_settings_v3';

const DEFAULT_SETTINGS: UserSettings = {
  voiceName: 'Sulafat',
  autoSpeakChat: false,
  personalityMode: 'Default Zoya',
  responseStyle: 'balanced',
  glowIntensity: 'normal'
};

type SettingsListener = (settings: UserSettings) => void;

class SettingsService {
  private currentSettings: UserSettings = DEFAULT_SETTINGS;
  private listeners: Set<SettingsListener> = new Set();

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): UserSettings {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const migrated = localStorage.getItem('nec_voice_v4_migrated');
        if (!migrated && parsed?.voiceName === 'Zephyr') {
          parsed.voiceName = 'Sulafat';
          localStorage.setItem('nec_voice_v4_migrated', '1');
          localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...parsed }));
        }
        this.currentSettings = { ...DEFAULT_SETTINGS, ...parsed };
      }
    } catch (e) {
      console.warn('[SettingsService] Storage load error:', e);
    }
    return this.currentSettings;
  }

  private saveToStorage(settings: UserSettings) {
    try {
      this.currentSettings = settings;
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      scheduleNativeBackupSync();
      this.notify();
    } catch (e) {
      console.warn('[SettingsService] Storage save error:', e);
    }
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener({ ...this.currentSettings });
      } catch (e) {
        console.warn('[SettingsService] Listener notification error:', e);
      }
    }
  }

  public subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.currentSettings });
    return () => this.listeners.delete(listener);
  }

  public async syncWithServer(): Promise<UserSettings> {
    return this.loadFromStorage();
  }

  public reloadFromStorage(): UserSettings {
    const loaded = this.loadFromStorage();
    this.notify();
    return loaded;
  }

  public getSettings(): UserSettings {
    return { ...this.currentSettings };
  }

  public updateSettings(partial: Partial<UserSettings>): UserSettings {
    const updated: UserSettings = {
      ...this.currentSettings,
      ...partial
    };
    this.saveToStorage(updated);
    return updated;
  }

  public setPersonalityMode(mode: ZoyaPersonalityMode): UserSettings {
    return this.updateSettings({ personalityMode: mode });
  }

  public resetToDefaults(): UserSettings {
    this.saveToStorage(DEFAULT_SETTINGS);
    return DEFAULT_SETTINGS;
  }
}

export const settingsService = new SettingsService();
