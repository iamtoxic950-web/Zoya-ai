import React, { useState, useCallback, useEffect, Component } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AICore3D } from './components/AICore3D';
import { useVoiceAssistant } from './hooks/useVoiceAssistant';
import { NavigationTab, ZoyaPersonalityMode, ReminderItem } from './types';
import { ZoyaSideDrawer } from './components/menu/ZoyaSideDrawer';
import { unlockAudioContext } from './utils/sfx';
import { ChatView } from './components/views/ChatView';
import { ImageGenerationView } from './components/views/ImageGenerationView';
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
          onOpenMenu={() => setIsMenuOpen(true)}
          dueReminder={dueReminder}
          onDismissDueReminder={() => setDueReminder(null)}
          onOpenReminders={() => {
            setDueReminder(null);
            setActiveTab('reminders');
          }}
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
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
              personalityMode={personalityMode}
            />
          </motion.div>
        )}

        {activeTab === 'images' && (
          <motion.div
            key="images-view"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            className="fixed inset-0 z-40"
          >
            <ImageGenerationView
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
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
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
              onSelectConversation={() => setActiveTab('chat')}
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
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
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
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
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
              onBackToVoice={() => setActiveTab('home')}
              onOpenMenu={() => setIsMenuOpen(true)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Slide-out Menu / Navigation Drawer */}
      <ZoyaSideDrawer
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        personalityMode={personalityMode}
      />

      {/* Clean Connection Notice */}
      {state === 'ERROR' && (
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full liquid-glass text-white/90 text-[11px] flex items-center gap-3 pointer-events-auto max-w-[92vw]"
        >
          <span className="truncate">{errorMsg || 'Connection interrupted.'}</span>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="text-white/60 hover:text-white underline cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            Settings
          </button>
          <button
            type="button"
            onClick={handleToggleZoya}
            className="px-3 py-1 rounded-full bg-white/[0.14] border border-white/[0.24] hover:bg-white/[0.22] text-white font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </motion.div>
      )}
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
