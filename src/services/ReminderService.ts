import { ReminderItem, ReminderRepeat } from '../types';
import { getAudioContext } from '../utils/sfx';
import { scheduleNativeBackupSync } from './LocalDeviceStorage';

const REMINDERS_STORAGE_KEY = 'zoya_reminders_v2';

type ReminderListener = (reminders: ReminderItem[]) => void;
type DueReminderListener = (reminder: ReminderItem) => void;

class ReminderService {
  private reminders: ReminderItem[] = [];
  private listeners: Set<ReminderListener> = new Set();
  private dueListeners: Set<DueReminderListener> = new Set();
  private checkInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.loadFromStorage();
    this.startChecker();
  }

  public subscribe(listener: ReminderListener): () => void {
    this.listeners.add(listener);
    listener([...this.reminders]);
    return () => this.listeners.delete(listener);
  }

  public onDueReminder(listener: DueReminderListener): () => void {
    this.dueListeners.add(listener);
    return () => this.dueListeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener([...this.reminders]);
      } catch (e) {
        console.warn('[ReminderService] Listener error:', e);
      }
    }
  }

  private loadFromStorage(): ReminderItem[] {
    try {
      const raw = localStorage.getItem(REMINDERS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.reminders = parsed;
        }
      }
    } catch (e) {
      console.warn('[ReminderService] Storage load error:', e);
    }
    return this.reminders;
  }

  private saveToStorage(items: ReminderItem[]) {
    try {
      this.reminders = items;
      localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(items));
      scheduleNativeBackupSync();
      this.notify();
    } catch (e) {
      console.warn('[ReminderService] Storage save error:', e);
    }
  }

  public async syncWithServer(): Promise<ReminderItem[]> {
    return [...this.loadFromStorage()];
  }

  public reloadFromStorage(): ReminderItem[] {
    const loaded = this.loadFromStorage();
    this.notify();
    return [...loaded];
  }

  public async createReminder(data: {
    title: string;
    datetime: string;
    repeat?: ReminderRepeat;
    note?: string;
  }): Promise<ReminderItem> {
    const title = data.title.trim();
    if (!title) throw new Error('Reminder title is required');

    const reminderId = `rem_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const newReminder: ReminderItem = {
      id: reminderId,
      title,
      datetime: data.datetime,
      repeat: data.repeat || 'none',
      note: data.note?.trim(),
      completed: false,
      createdAt: Date.now()
    };

    const current = this.loadFromStorage();
    const updated = [newReminder, ...current].sort(
      (a, b) => new Date(a.datetime).getTime() - new Date(b.datetime).getTime()
    );
    this.saveToStorage(updated);

    return newReminder;
  }

  public async updateReminder(
    id: string,
    updates: Partial<ReminderItem>
  ): Promise<ReminderItem> {
    const current = this.loadFromStorage();
    const idx = current.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error('Reminder not found');

    const updatedItem = {
      ...current[idx],
      ...updates,
      id
    };

    current[idx] = updatedItem;
    current.sort((a, b) => new Date(a.datetime).getTime() - new Date(b.datetime).getTime());
    this.saveToStorage([...current]);

    return updatedItem;
  }

  public async toggleComplete(id: string): Promise<ReminderItem> {
    const current = this.loadFromStorage();
    const item = current.find((r) => r.id === id);
    if (!item) throw new Error('Reminder not found');

    return this.updateReminder(id, { completed: !item.completed });
  }

  public async deleteReminder(id: string): Promise<void> {
    const current = this.loadFromStorage();
    const filtered = current.filter((r) => r.id !== id);
    this.saveToStorage(filtered);
  }

  public getAllReminders(): ReminderItem[] {
    return [...this.reminders];
  }

  private startChecker() {
    if (typeof window === 'undefined') return;
    if (this.checkInterval) clearInterval(this.checkInterval);

    this.checkInterval = setInterval(() => {
      this.checkDueReminders();
    }, 6000);
  }

  public checkDueReminders(): ReminderItem[] {
    const now = Date.now();
    const dueItems: ReminderItem[] = [];
    let stateChanged = false;

    for (let i = 0; i < this.reminders.length; i++) {
      const item = this.reminders[i];
      if (item.completed) continue;

      const dueTime = new Date(item.datetime).getTime();
      if (now >= dueTime && now - dueTime < 15 * 60 * 1000) {
        if (!item.lastNotifiedAt || now - item.lastNotifiedAt > 10 * 60 * 1000) {
          item.lastNotifiedAt = now;
          dueItems.push(item);
          stateChanged = true;

          this.playReminderChime();

          for (const listener of this.dueListeners) {
            try {
              listener(item);
            } catch {}
          }
        }
      }
    }

    if (stateChanged) {
      this.saveToStorage([...this.reminders]);
    }

    return dueItems;
  }

  private playReminderChime() {
    const ctx = getAudioContext();
    if (!ctx || ctx.state === 'suspended') return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.15);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.46);
    } catch {}
  }
}

export const reminderService = new ReminderService();
