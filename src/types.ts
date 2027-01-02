export type AssistantState =
  | 'DISCONNECTED'
  | 'IDLE'
  | 'CONNECTING'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR';

export interface ToolCall {
  name: string;
  args: any;
  id: string;
}

export type ZoyaPersonalityMode =
  | 'Default Zoya'
  | 'Friendly'
  | 'Teacher'
  | 'Professional'
  | 'Playful';

export type NavigationTab =
  | 'home'
  | 'chat'
  | 'history'
  | 'memory'
  | 'reminders'
  | 'settings';

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'pdf' | 'text';
  dataBase64?: string;
  textContent?: string;
  previewDataUrl?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'zoya';
  text: string;
  timestamp: number;
  audioBase64?: string;
  attachments?: ChatAttachment[];
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  type: 'voice' | 'text' | 'mixed';
  messages: ChatMessage[];
}

export type ReminderRepeat = 'none' | 'daily' | 'weekly' | 'weekdays';

export interface ReminderItem {
  id: string;
  title: string;
  datetime: string; // ISO string (e.g. YYYY-MM-DDTHH:mm)
  repeat: ReminderRepeat;
  note?: string;
  completed: boolean;
  createdAt: number;
  lastNotifiedAt?: number;
}

export interface UserSettings {
  voiceName: 'Umbriel' | 'Iapetus' | 'Orus' | 'Charon' | 'Puck' | 'Sulafat' | 'Aoede' | 'Kore' | 'Zephyr';
  autoSpeakChat: boolean;
  personalityMode: ZoyaPersonalityMode;
  responseStyle: 'concise' | 'balanced' | 'detailed';
  glowIntensity: 'low' | 'normal' | 'high';
}
