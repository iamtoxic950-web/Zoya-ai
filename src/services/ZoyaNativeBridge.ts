import { registerPlugin, Capacitor } from '@capacitor/core';

export interface NativeHUDState {
  listening: boolean;
  speaking: boolean;
  processing: boolean;
  statusText?: string;
  transcript?: string;
  stateName?: 'listening' | 'thinking' | 'executing' | 'speaking' | 'done' | 'failed' | 'ready';
  subtitle?: string;
  body?: string;
  progress?: number;
}

export interface NotificationPermissionStatus {
  granted: boolean;
  required: boolean;
  sdkInt?: number;
}

export interface ServiceStatuses {
  accessibilityEnabled: boolean;
  overlayGranted: boolean;
  foregroundRunning: boolean;
  micGranted: boolean;
  notificationsGranted: boolean;
  hudShowing: boolean;
  sdkInt: number;
  lastServiceError?: string;
}

export interface MacroDroidPayload {
  action: string;
  target?: string;
  value?: string;
  text?: string;
  command?: string;
}

export interface MacroDroidResult {
  success: boolean;
  action: string;
  message: string;
}

export interface MacroDroidStatus {
  installed: boolean;
  receiverReady: boolean;
  available: boolean;
  packageName: string;
  action: string;
}

export interface StorageStatus {
  granted: boolean;
  scoped: boolean;
  hasBackupFile: boolean;
  path?: string;
}

export interface ZoyaNativeBridgePlugin {
  // Platform & Environment
  isAndroidPlatform(): Promise<{ isAndroid: boolean; platform: string }>;

  // System Settings & Deep Links
  openAppSettings(): Promise<{ success: boolean }>;
  openAccessibilitySettings(): Promise<{ success: boolean }>;
  isAccessibilityServiceEnabled(): Promise<{ enabled: boolean }>;

  // Device-Local Storage & Backup
  getStorageStatus(): Promise<StorageStatus>;
  requestStoragePermission(): Promise<{ granted: boolean; scoped: boolean }>;
  saveLocalData(options: { data: string }): Promise<{ success: boolean; path?: string; message?: string }>;
  loadLocalData(): Promise<{ success: boolean; data: string }>;

  // Overlay / Floating HUD Window Permission & Controls
  checkOverlayPermission(): Promise<{ granted: boolean }>;
  requestOverlayPermission(): Promise<{ granted: boolean }>;
  showHUD(options?: { state?: string; text?: string }): Promise<{ success: boolean }>;
  hideHUD(): Promise<{ success: boolean }>;
  updateHUDState(state: NativeHUDState): Promise<{ success: boolean }>;

  // Android Permissions & Unified Service Health
  checkNotificationPermission(): Promise<NotificationPermissionStatus>;
  requestNotificationPermission(): Promise<NotificationPermissionStatus>;
  getServiceStatuses(): Promise<ServiceStatuses>;

  // Android Foreground Service for Audio Continuity
  startForegroundService(): Promise<{ success: boolean; running?: boolean; message?: string }>;
  stopForegroundService(): Promise<{ success: boolean; running?: boolean; message?: string }>;
  isForegroundServiceRunning(): Promise<{ running: boolean }>;

  // MacroDroid Direct Pairing & Automation Bridge
  isMacroDroidAvailable(): Promise<{ available: boolean }>;
  getMacroDroidStatus(): Promise<MacroDroidStatus>;
  openMacroDroid(): Promise<{ success: boolean; opened: string; message: string }>;
  testMacroDroidConnection(): Promise<MacroDroidResult>;
  executeMacroDroidCommand(payload: MacroDroidPayload): Promise<MacroDroidResult>;

  // Generic Function Dispatcher (Accessibility actions, apps, device status)
  dispatchFunction(options: { name: string; args?: any }): Promise<{ result: any }>;
}

const ZoyaNativeBridge = registerPlugin<ZoyaNativeBridgePlugin>('ZoyaAndroidBridge', {
  web: {
    async isAndroidPlatform() {
      return { isAndroid: false, platform: 'web' };
    },
    async openAppSettings() {
      return { success: false };
    },
    async openAccessibilitySettings() {
      return { success: false };
    },
    async isAccessibilityServiceEnabled() {
      return { enabled: false };
    },
    async getStorageStatus() {
      return { granted: true, scoped: true, hasBackupFile: false };
    },
    async requestStoragePermission() {
      return { granted: true, scoped: true };
    },
    async saveLocalData() {
      return { success: false };
    },
    async loadLocalData() {
      return { success: false, data: '' };
    },
    async checkOverlayPermission() {
      return { granted: false };
    },
    async requestOverlayPermission() {
      return { granted: false };
    },
    async showHUD() {
      return { success: false };
    },
    async hideHUD() {
      return { success: false };
    },
    async updateHUDState() {
      return { success: true };
    },
    async checkNotificationPermission() {
      return { granted: true, required: false };
    },
    async requestNotificationPermission() {
      return { granted: true, required: false };
    },
    async getServiceStatuses() {
      return {
        accessibilityEnabled: false,
        overlayGranted: false,
        foregroundRunning: false,
        micGranted: false,
        notificationsGranted: true,
        hudShowing: false,
        sdkInt: 0,
        lastServiceError: ''
      };
    },
    async startForegroundService() {
      return { success: false, running: false, message: 'Available inside the Android APK.' };
    },
    async stopForegroundService() {
      return { success: false, running: false };
    },
    async isForegroundServiceRunning() {
      return { running: false };
    },
    async isMacroDroidAvailable() {
      return { available: false };
    },
    async getMacroDroidStatus() {
      return {
        installed: false,
        receiverReady: false,
        available: false,
        packageName: 'com.arlosoft.macrodroid',
        action: 'com.zoya.app.ACTION_MACRODROID_COMMAND'
      };
    },
    async openMacroDroid() {
      return {
        success: false,
        opened: 'none',
        message: 'MacroDroid pairing is available in the Android APK.'
      };
    },
    async testMacroDroidConnection() {
      return {
        success: false,
        action: 'PING_TEST',
        message: 'MacroDroid pairing is available in the Android APK.'
      };
    },
    async executeMacroDroidCommand(payload: MacroDroidPayload) {
      return {
        success: false,
        action: payload.action,
        message: 'MacroDroid automation is only available on Android native devices.'
      };
    },
    async dispatchFunction(options: { name: string; args?: any }) {
      return { result: { message: `Web fallback: ${options.name}` } };
    }
  }
});

export { ZoyaNativeBridge };
export const isNativeAndroid = () =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
