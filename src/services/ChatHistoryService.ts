import { Conversation, ChatMessage, ChatAttachment } from '../types';
import { scheduleNativeBackupSync } from './LocalDeviceStorage';

const CHAT_STORAGE_KEY = 'zoya_chat_history_v2';
const ACTIVE_CONV_KEY = 'zoya_active_conv_id';

type HistoryListener = (conversations: Conversation[]) => void;

class ChatHistoryService {
  private conversations: Conversation[] = [];
  private activeConversationId: string | null = null;
  private listeners: Set<HistoryListener> = new Set();

  constructor() {
    this.loadFromStorage();
  }

  public subscribe(listener: HistoryListener): () => void {
    this.listeners.add(listener);
    listener([...this.conversations]);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener([...this.conversations]);
      } catch (e) {
        console.warn('[ChatHistoryService] Listener error:', e);
      }
    }
  }

  private loadFromStorage(): Conversation[] {
    try {
      const raw = localStorage.getItem(CHAT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.conversations = parsed;
        }
      }
      this.activeConversationId = localStorage.getItem(ACTIVE_CONV_KEY);
      if (!this.activeConversationId && this.conversations.length > 0) {
        this.activeConversationId = this.conversations[0].id;
      }
    } catch (e) {
      console.warn('[ChatHistoryService] Storage load error:', e);
    }
    return this.conversations;
  }

  private saveToStorage(convs: Conversation[]) {
    this.conversations = convs;
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(convs));
      scheduleNativeBackupSync();
    } catch (e) {
      // If base64 audio clips or image previews exceed localStorage quota, preserve all text history cleanly
      try {
        const textOnly = convs.map((c) => ({
          ...c,
          messages: c.messages.map(({ audioBase64: _audio, attachments, ...rest }) => ({
            ...rest,
            ...(attachments
              ? {
                  attachments: attachments.map(({ previewDataUrl: _preview, dataBase64: _b64, textContent: _txt, ...meta }) => meta)
                }
              : {})
          }))
        }));
        this.conversations = textOnly;
        localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(textOnly));
        scheduleNativeBackupSync();
      } catch (retryErr) {
        console.warn('[ChatHistoryService] Storage save error:', retryErr);
      }
    }
    this.notify();
  }

  public async syncWithServer(): Promise<Conversation[]> {
    return [...this.loadFromStorage()];
  }

  public reloadFromStorage(): Conversation[] {
    const loaded = this.loadFromStorage();
    this.notify();
    return [...loaded];
  }

  public getActiveConversationId(): string | null {
    return this.activeConversationId;
  }

  public setActiveConversationId(id: string | null) {
    this.activeConversationId = id;
    try {
      if (id) {
        localStorage.setItem(ACTIVE_CONV_KEY, id);
      } else {
        localStorage.removeItem(ACTIVE_CONV_KEY);
      }
    } catch {}
    this.notify();
  }

  public async getOrCreateActiveConversation(
    defaultType: 'voice' | 'text' = 'text'
  ): Promise<Conversation> {
    if (this.activeConversationId) {
      const found = this.conversations.find((c) => c.id === this.activeConversationId);
      if (found) return found;
    }

    if (this.conversations.length > 0) {
      this.activeConversationId = this.conversations[0].id;
      return this.conversations[0];
    }

    return this.createConversation('Active Session', defaultType);
  }

  public async createConversation(
    title = 'New Conversation',
    type: 'voice' | 'text' = 'text'
  ): Promise<Conversation> {
    const convId = `conv_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const now = Date.now();

    const newConv: Conversation = {
      id: convId,
      title,
      createdAt: now,
      updatedAt: now,
      type,
      messages: []
    };

    const current = this.loadFromStorage();
    const updated = [newConv, ...current].slice(0, 60);
    this.saveToStorage(updated);
    this.setActiveConversationId(newConv.id);

    return newConv;
  }

  public async addMessage(
    conversationId: string,
    message: { sender: 'user' | 'zoya'; text: string; audioBase64?: string; attachments?: ChatAttachment[] }
  ): Promise<Conversation> {
    const current = this.loadFromStorage();
    const convIndex = current.findIndex((c) => c.id === conversationId);

    if (convIndex === -1) {
      const titleSeed = message.text || message.attachments?.[0]?.name || 'New Conversation';
      const created = await this.createConversation(titleSeed.slice(0, 30));
      return this.addMessage(created.id, message);
    }

    const messageId = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const newMessage: ChatMessage = {
      id: messageId,
      sender: message.sender,
      text: message.text,
      timestamp: Date.now(),
      audioBase64: message.audioBase64,
      ...(message.attachments && message.attachments.length > 0 ? { attachments: message.attachments } : {})
    };

    const target = current[convIndex];
    const updatedMessages = [...target.messages, newMessage].slice(-120);

    let newTitle = target.title;
    if (
      (target.title === 'New Conversation' || target.title === 'Active Session') &&
      message.sender === 'user' &&
      (message.text || message.attachments?.[0]?.name)
    ) {
      newTitle = (message.text || message.attachments?.[0]?.name || 'Attachment').slice(0, 35).trim();
    }

    const updatedConv: Conversation = {
      ...target,
      title: newTitle,
      updatedAt: Date.now(),
      messages: updatedMessages
    };

    current[convIndex] = updatedConv;
    current.sort((a, b) => b.updatedAt - a.updatedAt);
    this.saveToStorage([...current]);

    return updatedConv;
  }

  public async renameConversation(id: string, newTitle: string): Promise<void> {
    const trimmed = newTitle.trim();
    if (!trimmed) return;

    const current = this.loadFromStorage();
    const idx = current.findIndex((c) => c.id === id);
    if (idx === -1) return;

    current[idx].title = trimmed;
    current[idx].updatedAt = Date.now();
    this.saveToStorage([...current]);
  }

  public async deleteConversation(id: string): Promise<void> {
    const current = this.loadFromStorage();
    const filtered = current.filter((c) => c.id !== id);
    this.saveToStorage(filtered);

    if (this.activeConversationId === id) {
      this.setActiveConversationId(filtered.length > 0 ? filtered[0].id : null);
    }
  }

  public async clearAllConversations(): Promise<void> {
    this.saveToStorage([]);
    this.setActiveConversationId(null);
  }

  public getAllConversations(): Conversation[] {
    return [...this.conversations];
  }

  public getRecentContext(maxMessages = 8): Array<{ role: 'user' | 'model'; text: string }> {
    if (!this.activeConversationId) return [];
    const conv = this.conversations.find((c) => c.id === this.activeConversationId);
    if (!conv || conv.messages.length === 0) return [];

    return conv.messages.slice(-maxMessages).map((m) => ({
      role: m.sender === 'user' ? 'user' : 'model',
      text: m.text
    }));
  }
}

export const chatHistoryService = new ChatHistoryService();
