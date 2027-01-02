import React, { useState, useEffect, useRef } from 'react';
import {
  Radio,
  Menu,
  Volume2,
  Mic,
  Sparkles,
  Download,
  Upload,
  RotateCcw,
  Check,
  CheckCircle2,
  Sliders,
  Database,
  Smartphone,
  Layers,
  Activity,
  Globe,
  ExternalLink,
  Cpu,
  HardDrive,
  Copy,
  ChevronDown,
  ChevronUp,
  Send
} from 'lucide-react';
import { UserSettings, ZoyaPersonalityMode } from '../../types';
import { settingsService } from '../../services/SettingsService';
import { memoryService } from '../../services/MemoryService';
import { chatHistoryService } from '../../services/ChatHistoryService';
import { reminderService } from '../../services/ReminderService';
import {
  collectLocalBackup,
  applyLocalBackup,
  getLocalDeviceId
} from '../../services/LocalDeviceStorage';
import {
  ZoyaNativeBridge,
  isNativeAndroid,
  MacroDroidStatus,
  StorageStatus
} from '../../services/ZoyaNativeBridge';
import { getApiBaseUrl, setApiBaseUrl, isAiStudioPreviewHost, probeBackendHealth, normalizeApiBaseUrl } from '../../config/api';

interface SettingsViewProps {
  onBackToVoice: () => void;
  onOpenMenu: () => void;
}

const MACRODROID_ACTION = 'com.zoya.app.ACTION_MACRODROID_COMMAND';

export function SettingsView({ onBackToVoice, onOpenMenu }: SettingsViewProps) {
  const [settings, setSettings] = useState<UserSettings>(settingsService.getSettings());
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isMicTesting, setIsMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Native Android & Permissions state
  const isAndroid = isNativeAndroid();
  const [accessibilityEnabled, setAccessibilityEnabled] = useState(false);
  const [overlayGranted, setOverlayGranted] = useState(false);
  const [foregroundRunning, setForegroundRunning] = useState(false);
  const [micGranted, setMicGranted] = useState(false);
  const [notificationsGranted, setNotificationsGranted] = useState(true);
  const [androidSdkInt, setAndroidSdkInt] = useState(0);
  const [lastServiceError, setLastServiceError] = useState('');
  const [hudActive, setHudActive] = useState(false);
  const [storageStatus, setStorageStatus] = useState<StorageStatus>({
    granted: true,
    scoped: true,
    hasBackupFile: false
  });
  const [macroStatus, setMacroStatus] = useState<MacroDroidStatus>({
    installed: false,
    receiverReady: false,
    available: false,
    packageName: 'com.arlosoft.macrodroid',
    action: MACRODROID_ACTION
  });
  const [showMacroGuide, setShowMacroGuide] = useState(false);
  const [customApiUrl, setCustomApiUrl] = useState(getApiBaseUrl());
  const [isApiUrlEditing, setIsApiUrlEditing] = useState(false);
  const [isTestingApi, setIsTestingApi] = useState(false);
  const [apiHealthNote, setApiHealthNote] = useState<{ ok: boolean; text: string } | null>(null);

  const deviceId = getLocalDeviceId();

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const refreshAndroidStatuses = () => {
    if (!isAndroid) return;
    ZoyaNativeBridge.getServiceStatuses()
      .then((res) => {
        setAccessibilityEnabled(Boolean(res.accessibilityEnabled));
        setOverlayGranted(Boolean(res.overlayGranted));
        setForegroundRunning(Boolean(res.foregroundRunning));
        setMicGranted(Boolean(res.micGranted));
        setNotificationsGranted(Boolean(res.notificationsGranted));
        setHudActive(Boolean(res.hudShowing));
        setAndroidSdkInt(Number(res.sdkInt || 0));
        setLastServiceError(String(res.lastServiceError || ''));
      })
      .catch(() => {
        ZoyaNativeBridge.isAccessibilityServiceEnabled()
          .then((res) => setAccessibilityEnabled(Boolean(res.enabled)))
          .catch(() => {});
        ZoyaNativeBridge.checkOverlayPermission()
          .then((res) => setOverlayGranted(Boolean(res.granted)))
          .catch(() => {});
        ZoyaNativeBridge.isForegroundServiceRunning()
          .then((res) => setForegroundRunning(Boolean(res.running)))
          .catch(() => {});
      });

    ZoyaNativeBridge.getStorageStatus()
      .then((res) => setStorageStatus(res))
      .catch(() => {});

    ZoyaNativeBridge.getMacroDroidStatus()
      .then((res) => setMacroStatus(res))
      .catch(() => {});
  };

  useEffect(() => {
    refreshAndroidStatuses();
    const unsub = settingsService.subscribe((s) => setSettings(s));

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        refreshAndroidStatuses();
      }
    };
    const handleFocus = () => refreshAndroidStatuses();
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleFocus);

    return () => {
      unsub();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAndroid]);

  const handleUpdate = (partial: Partial<UserSettings>) => {
    settingsService.updateSettings(partial);
    showToast('Saved');
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copied`);
    } catch {
      showToast(`Copy: ${text}`);
    }
  };

  const handleTestMic = async () => {
    if (isMicTesting) return;
    try {
      setIsMicTesting(true);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const buffer = new Uint8Array(analyser.frequencyBinCount);
      let count = 0;
      const interval = setInterval(() => {
        analyser.getByteFrequencyData(buffer);
        const avg = buffer.reduce((a, b) => a + b, 0) / buffer.length;
        setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
        count++;
        if (count > 30) {
          clearInterval(interval);
          stream.getTracks().forEach((t) => t.stop());
          audioCtx.close().catch(() => {});
          setIsMicTesting(false);
          setMicLevel(0);
        }
      }, 100);
    } catch {
      setIsMicTesting(false);
      setMicLevel(0);
      showToast('Microphone permission denied');
    }
  };

  const handleExportData = () => {
    const payload = collectLocalBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nec-backup-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Backup exported');
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = applyLocalBackup(String(reader.result || ''));
      if (result.success) {
        memoryService.reloadFromStorage();
        chatHistoryService.reloadFromStorage();
        reminderService.reloadFromStorage();
        settingsService.reloadFromStorage();
      }
      showToast(result.message);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleResetDefaults = () => {
    settingsService.resetToDefaults();
    showToast('Settings reset');
  };

  const handleRequestStorage = async () => {
    if (!isAndroid) {
      showToast('Browser local storage is already active');
      return;
    }
    try {
      const res = await ZoyaNativeBridge.requestStoragePermission();
      const updated = await ZoyaNativeBridge.getStorageStatus();
      setStorageStatus(updated);
      showToast(
        res.scoped
          ? 'Private device storage active (Android 11+)'
          : res.granted
          ? 'Storage permission granted'
          : 'Storage permission required'
      );
    } catch {
      showToast('Could not update storage permission');
    }
  };

  const handleOpenMacroDroid = async () => {
    if (!isAndroid) {
      showToast('MacroDroid pairing works in the Android APK');
      return;
    }
    const res = await ZoyaNativeBridge.openMacroDroid();
    showToast(res.message || 'Opened MacroDroid');
  };

  const handleTestMacroDroid = async () => {
    if (!isAndroid) {
      showToast('Install the Android APK to test MacroDroid');
      return;
    }
    const res = await ZoyaNativeBridge.testMacroDroidConnection();
    showToast(res.message || 'Test ping sent');
    refreshAndroidStatuses();
  };

  const personalityModes: Array<{
    mode: ZoyaPersonalityMode;
    label: string;
    description: string;
  }> = [
    {
      mode: 'Default Zoya',
      label: 'Default NEC',
      description: 'Calm, intelligent, and naturally conversational.'
    },
    {
      mode: 'Friendly',
      label: 'Friendly',
      description: 'Warm, supportive, and easy to talk to.'
    },
    {
      mode: 'Teacher',
      label: 'Teacher',
      description: 'Clear step-by-step explanations and examples.'
    },
    {
      mode: 'Professional',
      label: 'Professional',
      description: 'Focused, structured, and concise.'
    },
    {
      mode: 'Playful',
      label: 'Playful',
      description: 'Light, energetic, and witty.'
    }
  ];

  const macroStatusLabel = !isAndroid
    ? 'Android APK only'
    : macroStatus.receiverReady
    ? 'Paired & Ready'
    : macroStatus.installed
    ? 'Installed — Add Trigger'
    : 'Not Installed';

  const macroBadgeClass =
    macroStatus.receiverReady
      ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
      : macroStatus.installed
      ? 'bg-white/[0.1] text-white border border-white/[0.22]'
      : 'bg-white/[0.05] text-white/55 border border-white/[0.12]';

  return (
    <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-md text-white flex flex-col font-sans select-none overflow-hidden">
      {/* Header */}
      <header
        style={{
          paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))'
        }}
        className="relative z-10 pb-3 sm:px-6 liquid-glass-header flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToVoice}
            className="min-h-[38px] flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-white/[0.14] bg-white/[0.05] text-white/85 hover:text-white hover:bg-white/[0.1] transition-colors cursor-pointer text-[11px] shrink-0"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Voice</span>
          </button>
          <span className="text-[13px] font-medium text-white/90 truncate">Settings</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {toastMsg && (
            <span className="text-[11px] text-white/90 flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.12] border border-white/[0.2] max-w-[46vw] truncate">
              <Check className="w-3 h-3 shrink-0" />
              <span className="truncate">{toastMsg}</span>
            </span>
          )}

          <button
            type="button"
            onClick={onOpenMenu}
            className="min-h-[38px] flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-white/[0.14] bg-white/[0.05] text-white/85 hover:text-white hover:bg-white/[0.1] text-[11px] transition-colors cursor-pointer"
          >
            <Menu className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Menu</span>
          </button>
        </div>
      </header>

      {/* Content */}
      <main
        style={{
          paddingBottom: 'max(2rem, env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))'
        }}
        className="relative z-10 flex-1 overflow-y-auto sm:px-6 lg:px-8 py-5 max-w-4xl w-full mx-auto space-y-5"
      >
        {/* 1. Local Device Storage & Privacy (No login/signup) */}
        <section className="p-4 sm:p-5 rounded-3xl liquid-glass space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-white">
              <HardDrive className="w-4 h-4 text-white/80" />
              <h3 className="text-[13px] font-medium tracking-wide">
                Local Device Storage
              </h3>
            </div>
            <span className="text-[10px] px-2.5 py-0.5 rounded-full border border-white/[0.16] bg-white/[0.06] text-white/80">
              No login required
            </span>
          </div>

          <p className="text-[12px] text-white/60 leading-relaxed">
            Your memories, chats, and reminders are saved privately on this device only. Nobody else shares your data or ID.
          </p>

          <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-white/90 flex items-center gap-2 flex-wrap">
                <span>Device Storage</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-950/50 text-emerald-300 border border-emerald-500/30">
                  {!isAndroid
                    ? 'Browser Local Ready'
                    : storageStatus.scoped
                    ? 'Private App Storage Ready'
                    : storageStatus.granted
                    ? 'Granted'
                    : 'Permission Needed'}
                </span>
              </div>
              <div className="text-[11px] text-white/45 mt-1 truncate">
                Local ID: {deviceId}
              </div>
            </div>

            {isAndroid && !storageStatus.scoped && !storageStatus.granted && (
              <button
                type="button"
                onClick={handleRequestStorage}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-white/[0.22] bg-white/[0.08] hover:bg-white/[0.14] text-white text-[11px] cursor-pointer transition-colors shrink-0"
              >
                Allow Storage
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleExportData}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.14] hover:border-white/[0.28] bg-white/[0.05] text-white/85 hover:text-white text-[12px] flex items-center gap-2 cursor-pointer transition-all"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Backup</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.14] hover:border-white/[0.28] bg-white/[0.05] text-white/85 hover:text-white text-[12px] flex items-center gap-2 cursor-pointer transition-all"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import Backup</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportFile}
              className="hidden"
            />

            <button
              type="button"
              onClick={handleResetDefaults}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.14] hover:border-white/[0.28] bg-white/[0.05] text-white/75 hover:text-white text-[12px] flex items-center gap-2 cursor-pointer transition-all"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Settings</span>
            </button>
          </div>
        </section>

        {/* 2. MacroDroid Direct Pairing */}
        <section className="p-4 sm:p-5 rounded-3xl liquid-glass space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-white">
              <Cpu className="w-4 h-4 text-white/80" />
              <h3 className="text-[13px] font-medium tracking-wide">
                MacroDroid Pairing
              </h3>
            </div>
            <span className={`text-[10px] px-2.5 py-0.5 rounded-full ${macroBadgeClass}`}>
              {macroStatusLabel}
            </span>
          </div>

          <p className="text-[12px] text-white/60 leading-relaxed">
            Pair NEC directly with MacroDroid so voice commands can safely open apps, change volume, toggle flashlight, or open settings.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleOpenMacroDroid}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.2] bg-white/[0.1] hover:bg-white/[0.16] text-white text-[12px] flex items-center gap-2 cursor-pointer transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{macroStatus.installed ? 'Open MacroDroid' : 'Get MacroDroid'}</span>
            </button>

            <button
              type="button"
              onClick={handleTestMacroDroid}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.14] bg-white/[0.05] hover:bg-white/[0.12] text-white/85 hover:text-white text-[12px] flex items-center gap-2 cursor-pointer transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Test Connection</span>
            </button>

            <button
              type="button"
              onClick={() => {
                refreshAndroidStatuses();
                showToast(isAndroid ? 'Status refreshed' : 'APK required for pairing');
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-white/[0.14] bg-white/[0.04] hover:bg-white/[0.1] text-white/75 hover:text-white text-[12px] cursor-pointer transition-colors"
            >
              Re-check
            </button>
          </div>

          {/* Copyable Intent Action + 3-step Setup Guide */}
          <div className="rounded-2xl border border-white/[0.1] bg-white/[0.03] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowMacroGuide((v) => !v)}
              className="w-full px-3.5 py-3 flex items-center justify-between text-[12px] text-white/80 hover:text-white cursor-pointer"
            >
              <span>How to pair in 3 steps</span>
              {showMacroGuide ? (
                <ChevronUp className="w-4 h-4 text-white/55" />
              ) : (
                <ChevronDown className="w-4 h-4 text-white/55" />
              )}
            </button>

            {showMacroGuide && (
              <div className="px-3.5 pb-4 pt-1 border-t border-white/[0.08] space-y-2.5 text-[11px] text-white/65 leading-relaxed">
                <div>1. Open MacroDroid and create a new Macro.</div>
                <div>
                  2. Add Trigger &rarr; Connectivity &rarr; <strong>Intent Received</strong>, then paste this Action:
                </div>
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/40 border border-white/[0.12]">
                  <code className="text-[11px] text-white/90 break-all">
                    {MACRODROID_ACTION}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopyText(MACRODROID_ACTION, 'Action')}
                    className="p-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-white cursor-pointer shrink-0"
                    aria-label="Copy intent action"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div>
                  3. Use extras <code className="text-white/85">action</code>, <code className="text-white/85">target</code>, <code className="text-white/85">value</code>, <code className="text-white/85">text</code> in your MacroDroid actions, then tap <strong>Test Connection</strong>.
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 3. Android Permissions & Services */}
        <section className="p-4 sm:p-5 rounded-3xl liquid-glass space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-white">
              <Smartphone className="w-4 h-4 text-white/80" />
              <h3 className="text-[13px] font-medium tracking-wide">
                Android Permissions
              </h3>
            </div>
            <span className="text-[10px] px-2.5 py-0.5 rounded-full border border-white/[0.14] bg-white/[0.05] text-white/70">
              {isAndroid ? 'Android App' : 'Web Browser'}
            </span>
          </div>

          <div className="space-y-2.5">
            {/* Accessibility */}
            <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-white/90 flex items-center gap-2 flex-wrap">
                  <Activity className="w-3.5 h-3.5 text-white/75" />
                  <span>Accessibility Service</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full ${
                      accessibilityEnabled
                        ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                        : 'bg-white/[0.06] text-white/60 border border-white/[0.12]'
                    }`}
                  >
                    {accessibilityEnabled ? 'Enabled' : 'Off'}
                  </span>
                </div>
                <div className="text-[11px] text-white/45 mt-1">
                  Enables NEC&apos;s voice-controlled screen pointer to tap, swipe, type, and control media across any app.
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isAndroid) {
                    ZoyaNativeBridge.openAccessibilitySettings();
                  } else {
                    showToast('Available inside the Android APK');
                  }
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-white/[0.16] bg-white/[0.05] hover:bg-white/[0.12] text-white/85 hover:text-white text-[11px] flex items-center gap-1.5 self-start sm:self-auto cursor-pointer transition-colors shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Settings</span>
              </button>
            </div>

            {/* Overlay Notch */}
            <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-white/90 flex items-center gap-2 flex-wrap">
                  <Layers className="w-3.5 h-3.5 text-white/75" />
                  <span>Floating HUD</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full ${
                      overlayGranted
                        ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                        : 'bg-white/[0.06] text-white/60 border border-white/[0.12]'
                    }`}
                  >
                    {overlayGranted ? 'Granted' : 'Off'}
                  </span>
                </div>
                <div className="text-[11px] text-white/45 mt-1">
                  Displays the floating voice status pill and small screen cursor above other apps.
                </div>
              </div>
              {!overlayGranted ? (
                <button
                  type="button"
                  onClick={() => {
                    if (isAndroid) {
                      ZoyaNativeBridge.requestOverlayPermission().then((res) => {
                        setOverlayGranted(Boolean(res.granted));
                      });
                    } else {
                      showToast('Available inside the Android APK');
                    }
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-white/[0.16] bg-white/[0.06] hover:bg-white/[0.12] text-white text-[11px] self-start sm:self-auto cursor-pointer transition-colors shrink-0"
                >
                  Allow Overlay
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (hudActive) {
                      ZoyaNativeBridge.hideHUD();
                      setHudActive(false);
                    } else {
                      ZoyaNativeBridge.showHUD({ text: 'NEC Active' });
                      setHudActive(true);
                    }
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-white/[0.16] bg-white/[0.06] hover:bg-white/[0.12] text-white text-[11px] self-start sm:self-auto cursor-pointer transition-colors shrink-0"
                >
                  {hudActive ? 'Hide HUD' : 'Show HUD'}
                </button>
              )}
            </div>

            {/* Notifications Permission (Android 13+) */}
            {isAndroid && androidSdkInt >= 33 && (
              <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-[12px] font-medium text-white/90 flex items-center gap-2 flex-wrap">
                    <Activity className="w-3.5 h-3.5 text-white/75" />
                    <span>Notifications (Android 13+)</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full ${
                        notificationsGranted
                          ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                          : 'bg-white/[0.06] text-white/60 border border-white/[0.12]'
                      }`}
                    >
                      {notificationsGranted ? 'Allowed' : 'Off'}
                    </span>
                  </div>
                  <div className="text-[11px] text-white/45 mt-1">
                    Needed to display the persistent voice status notification smoothly.
                  </div>
                </div>
                {!notificationsGranted && (
                  <button
                    type="button"
                    onClick={() => {
                      ZoyaNativeBridge.requestNotificationPermission()
                        .then((res) => {
                          setNotificationsGranted(Boolean(res.granted));
                          showToast(res.granted ? 'Notifications allowed' : 'Notification permission denied');
                        })
                        .catch(() => showToast('Could not request notification permission'));
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-white/[0.16] bg-white/[0.06] hover:bg-white/[0.12] text-white text-[11px] self-start sm:self-auto cursor-pointer transition-colors shrink-0"
                  >
                    Allow
                  </button>
                )}
              </div>
            )}

            {/* Foreground Service */}
            <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-[12px] font-medium text-white/90 flex items-center gap-2 flex-wrap">
                  <Activity className="w-3.5 h-3.5 text-white/75" />
                  <span>Background Voice Service</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full ${
                      foregroundRunning
                        ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                        : 'bg-white/[0.06] text-white/60 border border-white/[0.12]'
                    }`}
                  >
                    {foregroundRunning ? 'Running' : 'Standby'}
                  </span>
                  {isAndroid && !micGranted && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-950/50 text-amber-300 border border-amber-500/30">
                      Mic needed
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-white/45 mt-1">
                  Keeps live voice connected smoothly when you switch apps (Android 15 safe).
                </div>
                {lastServiceError && (
                  <div className="text-[11px] text-amber-300/90 mt-1 leading-snug">
                    {lastServiceError}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isAndroid) {
                    showToast('Available inside the Android APK');
                    return;
                  }
                  if (foregroundRunning) {
                    ZoyaNativeBridge.stopForegroundService().then((res) => {
                      setForegroundRunning(Boolean(res?.running));
                      refreshAndroidStatuses();
                    });
                  } else {
                    ZoyaNativeBridge.startForegroundService()
                      .then((res) => {
                        const ok = Boolean(res?.success);
                        setForegroundRunning(Boolean(res?.running ?? ok));
                        setLastServiceError(ok ? '' : String(res?.message || 'Service could not start.'));
                        if (!ok) {
                          showToast(res?.message || 'Allow Microphone permission first');
                        } else {
                          showToast('Background service started');
                        }
                        refreshAndroidStatuses();
                      })
                      .catch((err) => {
                        setForegroundRunning(false);
                        showToast(err?.message || 'Could not start service');
                      });
                  }
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-white/[0.16] bg-white/[0.05] hover:bg-white/[0.12] text-white/85 hover:text-white text-[11px] self-start sm:self-auto cursor-pointer transition-colors shrink-0"
              >
                {foregroundRunning ? 'Stop' : 'Start'}
              </button>
            </div>

            {/* Open-Source Self-Hosted Backend URL */}
            <div className="p-3.5 rounded-2xl border border-white/[0.1] bg-white/[0.03] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-medium text-white/90 flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-white/75" />
                  <span>Server URL</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isTestingApi}
                    onClick={async () => {
                      setIsTestingApi(true);
                      setApiHealthNote(null);
                      const probeTarget = isApiUrlEditing ? customApiUrl : getApiBaseUrl();
                      const res = await probeBackendHealth(probeTarget || undefined, 6000);
                      setApiHealthNote({ ok: res.ok && res.geminiConfigured, text: res.reason });
                      setIsTestingApi(false);
                    }}
                    className="min-h-[34px] px-3 py-1 rounded-xl border border-white/[0.15] bg-white/[0.05] hover:bg-white/[0.12] text-[11px] text-white/85 hover:text-white cursor-pointer disabled:opacity-45 transition-colors"
                  >
                    {isTestingApi ? 'Testing...' : 'Test'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsApiUrlEditing((v) => !v)}
                    className="min-h-[34px] px-3 py-1 rounded-xl border border-white/[0.14] bg-white/[0.04] hover:bg-white/[0.1] text-[11px] text-white/80 hover:text-white cursor-pointer transition-colors"
                  >
                    {isApiUrlEditing ? 'Done' : 'Change'}
                  </button>
                </div>
              </div>
              <div className="text-[11px] text-white/45 truncate">
                {isAiStudioPreviewHost()
                  ? 'AI Studio server (active in preview)'
                  : customApiUrl || getApiBaseUrl() || 'Same-origin server'}
              </div>
              {apiHealthNote && (
                <div
                  className={`text-[11px] leading-snug ${
                    apiHealthNote.ok ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {apiHealthNote.text}
                </div>
              )}
              {isApiUrlEditing && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                  <input
                    type="url"
                    value={customApiUrl}
                    onChange={(e) => setCustomApiUrl(e.target.value)}
                    placeholder="https://zoya-ai-ka50.onrender.com"
                    className="w-full bg-black/40 border border-white/[0.16] rounded-xl px-3 py-2 text-[12px] text-white focus:outline-none focus:border-white/45"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const normalized = normalizeApiBaseUrl(customApiUrl);
                        setApiBaseUrl(normalized || null);
                        setCustomApiUrl(getApiBaseUrl());
                        setApiHealthNote(null);
                        setIsApiUrlEditing(false);
                        showToast('Server URL saved');
                      }}
                      className="min-h-[36px] px-3 bg-white/[0.12] border border-white/[0.22] text-white text-[11px] rounded-xl cursor-pointer hover:bg-white/[0.18]"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setApiBaseUrl(null);
                        setCustomApiUrl(getApiBaseUrl());
                        setApiHealthNote(null);
                        setIsApiUrlEditing(false);
                        showToast('Server URL reset');
                      }}
                      className="min-h-[36px] px-3 border border-white/[0.14] text-white/70 hover:text-white text-[11px] rounded-xl cursor-pointer hover:bg-white/[0.08]"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 4. Personality */}
        <section className="p-4 sm:p-5 rounded-3xl liquid-glass space-y-3">
          <div className="flex items-center gap-2 text-white">
            <Sparkles className="w-4 h-4 text-white/80" />
            <h3 className="text-[13px] font-medium tracking-wide">Personality</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {personalityModes.map((item) => {
              const isActive = settings.personalityMode === item.mode;
              return (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => handleUpdate({ personalityMode: item.mode })}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                    isActive
                      ? 'border-white/[0.28] bg-white/[0.11] text-white'
                      : 'border-white/[0.09] bg-white/[0.03] text-white/75 hover:border-white/[0.18] hover:text-white'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[12px] font-medium">{item.label}</span>
                    {isActive && <CheckCircle2 className="w-4 h-4 text-white shrink-0" />}
                  </div>
                  <p className="text-[11px] text-white/50 leading-relaxed">
                    {item.description}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* 5. Voice & Style */}
        <section className="p-4 sm:p-5 rounded-3xl liquid-glass space-y-4">
          <div className="flex items-center gap-2 text-white">
            <Volume2 className="w-4 h-4 text-white/80" />
            <h3 className="text-[13px] font-medium tracking-wide">Voice &amp; Audio</h3>
          </div>

          <div className="flex flex-wrap gap-2">
            {([
              { id: 'Umbriel', label: 'Umbriel (Pure Jarvis)' },
              { id: 'Iapetus', label: 'Iapetus (British)' },
              { id: 'Orus', label: 'Orus (RP)' },
              { id: 'Charon', label: 'Charon (Deep)' },
              { id: 'Puck', label: 'Puck' },
              { id: 'Sulafat', label: 'Sulafat' },
              { id: 'Aoede', label: 'Aoede' },
              { id: 'Kore', label: 'Kore' },
              { id: 'Zephyr', label: 'Zephyr' },
            ] as const).map((voice) => (
              <button
                key={voice.id}
                type="button"
                onClick={() => handleUpdate({ voiceName: voice.id })}
                className={`min-h-[38px] px-4 py-1.5 rounded-xl text-[12px] transition-all cursor-pointer border ${
                  settings.voiceName === voice.id
                    ? 'border-white/[0.28] bg-white/[0.12] text-white'
                    : 'border-white/[0.1] bg-white/[0.03] text-white/65 hover:border-white/[0.2] hover:text-white'
                }`}
              >
                {voice.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-white/[0.08] gap-3">
            <div>
              <span className="text-[12px] text-white/90 block">Read chat replies aloud</span>
              <span className="text-[11px] text-white/45">
                Auto-play voice in text chat mode
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleUpdate({ autoSpeakChat: !settings.autoSpeakChat })}
              className={`w-11 h-6 rounded-full transition-colors relative cursor-pointer border shrink-0 ${
                settings.autoSpeakChat
                  ? 'bg-white/[0.22] border-white/45'
                  : 'bg-black/40 border-white/[0.15]'
              }`}
              aria-label="Toggle auto speak chat"
            >
              <span
                className={`absolute top-0.5 w-4 h-4 rounded-full transition-all ${
                  settings.autoSpeakChat ? 'right-1 bg-white' : 'left-1 bg-white/55'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-white/[0.08] gap-3">
            <div>
              <span className="text-[12px] text-white/90 block">Microphone test</span>
              <span className="text-[11px] text-white/45">
                Check input level on this device
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {isMicTesting && (
                <div className="w-16 h-1.5 bg-white/[0.1] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-white transition-all duration-100"
                    style={{ width: `${micLevel}%` }}
                  />
                </div>
              )}
              <button
                type="button"
                onClick={handleTestMic}
                disabled={isMicTesting}
                className="min-h-[36px] px-3 py-1 rounded-xl border border-white/[0.15] hover:border-white/[0.3] text-white/85 hover:text-white text-[11px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Mic className="w-3.5 h-3.5" />
                <span>{isMicTesting ? 'Listening' : 'Test'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-white/[0.08]">
            <div>
              <label className="flex items-center gap-1.5 text-[11px] text-white/55 mb-2">
                <Sliders className="w-3 h-3" /> Response style
              </label>
              <div className="flex gap-2">
                {(['concise', 'balanced', 'detailed'] as const).map((style) => (
                  <button
                    key={style}
                    type="button"
                    onClick={() => handleUpdate({ responseStyle: style })}
                    className={`flex-1 min-h-[36px] py-1.5 rounded-xl text-[11px] transition-all cursor-pointer border capitalize ${
                      settings.responseStyle === style
                        ? 'border-white/[0.28] bg-white/[0.12] text-white'
                        : 'border-white/[0.1] bg-white/[0.03] text-white/60 hover:text-white'
                    }`}
                  >
                    {style}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-[11px] text-white/55 mb-2">
                <Database className="w-3 h-3" /> Planet glow
              </label>
              <div className="flex gap-2">
                {(['low', 'normal', 'high'] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => handleUpdate({ glowIntensity: level })}
                    className={`flex-1 min-h-[36px] py-1.5 rounded-xl text-[11px] transition-all cursor-pointer border capitalize ${
                      settings.glowIntensity === level
                        ? 'border-white/[0.28] bg-white/[0.12] text-white'
                        : 'border-white/[0.1] bg-white/[0.03] text-white/60 hover:text-white'
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
