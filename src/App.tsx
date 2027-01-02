import React, { useState, useCallback, useEffect, Component } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AICore3D } from './components/AICore3D';
import { useVoiceAssistant } from './hooks/useVoiceAssistant';
import { NavigationTab, ZoyaPersonalityMode, ReminderItem } from './types';
import { ZoyaSideDrawer } from './components/menu/ZoyaSideDrawer';
import { unlockAudioContext } from './utils/sfx';
import { ChatView } from './components/views/ChatView';
import { ChatHistoryView } from './components/views/ChatHistoryView';
import { MemoryView } from './components/views/MemoryView';
import { RemindersView } from './components/views/RemindersView';
import { SettingsView } from './components/views/SettingsView';
import { settingsService } from './services/SettingsService';
import { reminderService } from './services/ReminderService';
import { chatHistoryService } from './services/ChatHistoryService';
import { memoryService } from './services/MemoryService';
import { hydrateFromNativeStorageIfEmpty } from './services/LocalDeviceStorage';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ScreenPointerOverlay } from './components/ScreenPointerOverlay';
import { screenPointerController } from './services/ScreenPointerController';

function ZoyaApp() {
  const { user, uid } = useAuth();
  const [activeTab, setActiveTab] = useState<NavigationTab>('home');
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [personalityMode, setPersonalityMode] = useState<ZoyaPersonalityMode>(
    settingsService.getSettings().personalityMode
  );
  const [dueReminder, setDueReminder] = useState<ReminderItem | null>(null);

  const {
    state,
    errorMsg,
    isMicActive,
    micWarning,
    liveTranscript,
    isTranscriptFinal,
    requestMicAccess,
    sendTextPrompt,
    toggleConnection,
    analyser,
    outputAnalyser,
    hudMessages,
    systemLogs,
    pipelineStage
  } = useVoiceAssistant();

  const isConnected = state !== 'DISCONNECTED' && state !== 'ERROR';

  // Restore device-local memories/data from Android private storage backup if WebView cache was cleared
  useEffect(() => {
    if (uid) {
      hydrateFromNativeStorageIfEmpty()
        .then((restored) => {
          if (restored) {
            memoryService.reloadFromStorage();
            chatHistoryService.reloadFromStorage();
            reminderService.reloadFromStorage();
            settingsService.reloadFromStorage();
          }
        })
        .catch(() => {});
    }
  }, [uid]);

  // Subscribe to personality updates & due reminders
  useEffect(() => {
    const unsubSettings = settingsService.subscribe((s) => {
      setPersonalityMode(s.personalityMode);
    });

    const unsubReminders = reminderService.onDueReminder((reminder) => {
      setDueReminder(reminder);
    });

    return () => {
      unsubSettings();
      unsubReminders();
    };
  }, []);

  useEffect(() => {
    screenPointerController.registerAppHooks({
      navigateTab: setActiveTab,
      openMenu: () => setIsMenuOpen(true),
      closeMenu: () => setIsMenuOpen(false),
      getActiveTab: () => activeTab,
    });
  }, [activeTab]);

  const handleToggleZoya = useCallback(() => {
    unlockAudioContext().catch(() => {});
    toggleConnection();
  }, [toggleConnection]);

  const handleSelectTab = useCallback((tab: NavigationTab) => {
    setActiveTab(tab);
    setIsMenuOpen(false);
  }, []);

  const handleNewChatFromHistory = useCallback(() => {
    chatHistoryService.createConversation('New Conversation', 'text');
    setActiveTab('chat');
  }, []);

  const handleOpenMenu = useCallback(() => setIsMenuOpen(true), []);
  const handleCloseMenu = useCallback(() => setIsMenuOpen(false), []);
  const handleBackToVoice = useCallback(() => setActiveTab('home'), []);
  const handleDismissDueReminder = useCallback(() => setDueReminder(null), []);
  const handleOpenReminders = useCallback(() => {
    setDueReminder(null);
    setActiveTab('reminders');
  }, []);
  const handleSelectConversation = useCallback(() => setActiveTab('chat'), []);

  return (
    <div className="fixed inset-0 bg-[#000000] text-white overflow-hidden select-none font-sans">
      {/* 3D Deep Space & Living White Planet Core (Opens directly with zero entry animation) */}
      <div
        className={`fixed inset-0 w-full h-full transition-opacity duration-300 ${
          activeTab !== 'home' ? 'opacity-25 pointer-events-none' : 'opacity-100'
        }`}
      >
        <AICore3D
          state={state}
          analyser={analyser}
          outputAnalyser={outputAnalyser}
          toggleConnection={handleToggleZoya}
          hudMessages={hudMessages}
          systemLogs={systemLogs}
          pipelineStage={pipelineStage}
          isConnected={isConnected}
          isMicActive={isMicActive}
          micWarning={micWarning}
          liveTranscript={liveTranscript}
          isTranscriptFinal={isTranscriptFinal}
          requestMicAccess={requestMicAccess}
          sendTextPrompt={sendTextPrompt}
          showHud={activeTab === 'home'}
          isActive={activeTab === 'home'}
          onOpenMenu={handleOpenMenu}
          dueReminder={dueReminder}
          onDismissDueReminder={handleDismissDueReminder}
          onOpenReminders={handleOpenReminders}
        />
      </div>

      {/* Feature Views Overlays */}
      <AnimatePresence mode="wait">
        {activeTab === 'chat' && (
          <motion.div
            key="chat-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <ChatView
              onBackToVoice={handleBackToVoice}
              onOpenMenu={handleOpenMenu}
              personalityMode={personalityMode}
            />
          </motion.div>
        )}

        {activeTab === 'history' && (
          <motion.div
            key="history-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <ChatHistoryView
              onBackToVoice={handleBackToVoice}
              onOpenMenu={handleOpenMenu}
              onSelectConversation={handleSelectConversation}
              onNewChat={handleNewChatFromHistory}
            />
          </motion.div>
        )}

        {activeTab === 'memory' && (
          <motion.div
            key="memory-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <MemoryView
              onBackToVoice={handleBackToVoice}
              onOpenMenu={handleOpenMenu}
            />
          </motion.div>
        )}

        {activeTab === 'reminders' && (
          <motion.div
            key="reminders-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <RemindersView
              onBackToVoice={handleBackToVoice}
              onOpenMenu={handleOpenMenu}
            />
          </motion.div>
        )}

        {activeTab === 'settings' && (
          <motion.div
            key="settings-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <SettingsView
              onBackToVoice={handleBackToVoice}
              onOpenMenu={handleOpenMenu}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Slide-out Menu / Navigation Drawer */}
      <ZoyaSideDrawer
        isOpen={isMenuOpen}
        onClose={handleCloseMenu}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        personalityMode={personalityMode}
      />

      {/* Clean Connection Notice */}
      {state === 'ERROR' && (
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          style={{ top: 'calc(max(1.1rem, env(safe-area-inset-top)) + 3rem)' }}
          className="fixed left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-2xl liquid-glass text-white/90 text-[11px] flex items-center gap-2.5 pointer-events-auto max-w-[92vw]"
        >
          <span className="truncate">{errorMsg || 'Connection interrupted.'}</span>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="min-h-[30px] px-2 text-white/70 hover:text-white underline cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            Settings
          </button>
          <button
            type="button"
            onClick={handleToggleZoya}
            className="min-h-[30px] px-3 py-1 rounded-xl bg-white/[0.14] border border-white/[0.24] hover:bg-white/[0.22] text-white font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </motion.div>
      )}

      {/* Voice-Operated Screen Pointer Overlay */}
      <ScreenPointerOverlay />
    </div>
  );
}

class AppErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err: unknown) {
    console.error('[NEC AppBoundary] Recovered runtime error:', err);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 bg-[#000000] text-white flex flex-col items-center justify-center p-6 text-center select-none font-sans">
          <div className="w-24 h-24 rounded-full mb-6 bg-gradient-to-br from-white via-zinc-300 to-zinc-700 shadow-[0_0_60px_rgba(255,255,255,0.2)]" />
          <p className="text-sm text-white/80 mb-4 tracking-wide">NEC paused unexpectedly.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-5 py-2.5 rounded-full liquid-glass text-xs tracking-widest uppercase text-white hover:bg-white/[0.14] transition-colors cursor-pointer"
          >
            Reload NEC
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AuthProvider>
        <ZoyaApp />
      </AuthProvider>
    </AppErrorBoundary>
  );
}
