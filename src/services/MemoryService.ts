import { getLocalDeviceId, scheduleNativeBackupSync } from './LocalDeviceStorage';

export interface SavedMemory {
  id: string;
  uid?: string;
  content: string;
  category?: string;
  createdAt?: number;
  updatedAt?: number;
  timestamp: number;
}

const LOCAL_STORAGE_KEY = 'zoya_neural_memories_v2';
type MemoryListener = (memories: SavedMemory[]) => void;

class MemoryService {
  private localCache: SavedMemory[] = [];
  private listeners: Set<MemoryListener> = new Set();

  constructor() {
    this.loadFromLocalStorage();
  }

  public subscribe(listener: MemoryListener): () => void {
    this.listeners.add(listener);
    listener([...this.localCache]);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener([...this.localCache]);
      } catch (e) {
        console.warn('[MemoryService] Listener error:', e);
      }
    }
  }

  private loadFromLocalStorage(): SavedMemory[] {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.localCache = parsed;
        }
      }
    } catch (e) {
      console.warn('[MemoryService] Local storage load error:', e);
    }
    return this.localCache;
  }

  private saveToLocalStorage(memories: SavedMemory[]) {
    try {
      this.localCache = memories;
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(memories));
      scheduleNativeBackupSync();
      this.notify();
    } catch (e) {
      console.warn('[MemoryService] Local storage save error:', e);
    }
  }

  /**
   * Loads memories strictly from this device's local storage.
   */
  public async loadAllMemories(): Promise<SavedMemory[]> {
    return [...this.loadFromLocalStorage()];
  }

  /**
   * Saves a new memory locally on this device (no login required, no cross-user collision).
   */
  public async saveMemory(
    content: string,
    category = 'user_preference'
  ): Promise<{ success: boolean; memory: SavedMemory }> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Memory content cannot be empty');
    }

    const memoryId = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const now = Date.now();

    const memoryItem: SavedMemory = {
      id: memoryId,
      uid: getLocalDeviceId(),
      content: trimmed,
      category,
      createdAt: now,
      updatedAt: now,
      timestamp: now
    };

    const current = this.loadFromLocalStorage();
    const filtered = current.filter(
      (m) => m.content.toLowerCase().trim() !== trimmed.toLowerCase()
    );
    const updated = [memoryItem, ...filtered].slice(0, 200);
    this.saveToLocalStorage(updated);

    return { success: true, memory: memoryItem };
  }

  public async updateMemory(
    id: string,
    newContent: string,
    newCategory?: string
  ): Promise<SavedMemory> {
    const trimmed = newContent.trim();
    if (!trimmed) throw new Error('Content cannot be empty');

    const current = this.loadFromLocalStorage();
    const idx = current.findIndex((m) => m.id === id);
    if (idx === -1) throw new Error('Memory not found');

    const now = Date.now();
    const updatedItem: SavedMemory = {
      ...current[idx],
      content: trimmed,
      category: newCategory || current[idx].category || 'general',
      updatedAt: now,
      timestamp: now
    };

    current[idx] = updatedItem;
    this.saveToLocalStorage([...current]);
    return updatedItem;
  }

  public async deleteMemory(id: string): Promise<void> {
    const current = this.loadFromLocalStorage();
    const filtered = current.filter((m) => m.id !== id);
    this.saveToLocalStorage(filtered);
  }

  public async clearAllMemories(): Promise<void> {
    this.saveToLocalStorage([]);
  }

  public reloadFromStorage(): SavedMemory[] {
    const loaded = this.loadFromLocalStorage();
    this.notify();
    return [...loaded];
  }

  public getPromptContext(): string {
    const memories = this.loadFromLocalStorage();
    if (memories.length === 0) return '';
    const lines = memories.slice(0, 25).map((m) => `- ${m.content}`);
    return `\n# ACTIVE USER MEMORIES (saved locally on this device):\n${lines.join('\n')}\n`;
  }

  public getMemoriesList(): string[] {
    return this.loadFromLocalStorage().map((m) => m.content);
  }

  public getMemories(): SavedMemory[] {
    return [...this.loadFromLocalStorage()];
  }
}

export const memoryService = new MemoryService();
