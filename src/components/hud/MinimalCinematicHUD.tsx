import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Menu, Bell } from 'lucide-react';
import { AssistantState, ReminderItem } from '../../types';
import { VoiceVisualizer } from '../VoiceVisualizer';
import { SpeechSubtitleHUD } from './SpeechSubtitleHUD';
import { HudMessage } from '../../hooks/useVoiceAssistant';
import { NecMark } from '../NecMark';

interface MinimalCinematicHUDProps {
  state: AssistantState;
  logs?: string[];
  pipelineStage?: number;
  analyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  isConnected: boolean;
  isMicActive?: boolean;
  micWarning?: string | null;
  liveTranscript?: string;
  isTranscriptFinal?: boolean;
  requestMicAccess?: () => Promise<boolean>;
  sendTextPrompt?: (text: string) => void;
  hudMessages: HudMessage[];
  toggleConnection: () => void;
  onOpenMenu?: () => void;
  dueReminder?: ReminderItem | null;
  onDismissDueReminder?: () => void;
  onOpenReminders?: () => void;
}

function getCompactStatus(state: AssistantState): string {
  switch (state) {
    case 'DISCONNECTED':
      return 'Offline';
    case 'CONNECTING':
      return 'Connecting';
    case 'LISTENING':
      return 'Listening';
    case 'THINKING':
      return 'Thinking';
    case 'SPEAKING':
      return 'Speaking';
    case 'INTERRUPTED':
      return 'Listening';
    case 'ERROR':
      return 'Error';
    case 'IDLE':
    default:
      return 'Ready';
  }
}

export function MinimalCinematicHUD({
  state,
  analyser,
  outputAnalyser,
  isConnected,
  isMicActive,
  requestMicAccess,
  liveTranscript = '',
  hudMessages,
  toggleConnection,
  onOpenMenu,
  dueReminder,
  onDismissDueReminder,
  onOpenReminders
}: MinimalCinematicHUDProps) {
  const handlePrimaryStatusClick = () => {
    if (isConnected && !isMicActive && requestMicAccess) {
      requestMicAccess();
    } else {
      toggleConnection();
    }
  };

  return (
    <div
      style={{
        paddingTop: 'max(1.1rem, env(safe-area-inset-top))',
        paddingBottom: 'max(1.1rem, env(safe-area-inset-bottom))',
        paddingLeft: 'max(1.1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1.1rem, env(safe-area-inset-right))'
      }}
      className="fixed inset-0 pointer-events-none z-30 font-sans text-white select-none flex flex-col justify-between overflow-hidden"
    >
      {/* Top Bar: clean, uncluttered corner controls */}
      <div className="w-full flex items-center justify-between z-50">
        <div className="pointer-events-auto">
          <button
            type="button"
            onClick={handlePrimaryStatusClick}
            className="min-h-[34px] text-[11px] tracking-wide px-3.5 py-1.5 rounded-full liquid-glass-pill text-white/75 hover:text-white hover:bg-white/[0.09] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {getCompactStatus(state)}
          </button>
        </div>

        {onOpenMenu && (
          <div className="pointer-events-auto">
            <button
              type="button"
              onClick={onOpenMenu}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-full liquid-glass-pill text-white/85 hover:text-white hover:bg-white/[0.1] text-[12px] tracking-wide transition-all cursor-pointer whitespace-nowrap shrink-0"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
              <span className="hidden sm:inline">Menu</span>
            </button>
          </div>
        )}
      </div>

      {/* Due Reminder Floating Glass Alert */}
      <AnimatePresence>
        {dueReminder && (
          <motion.div
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -16, scale: 0.96 }}
            className="fixed top-18 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl liquid-glass text-white flex items-center gap-3 pointer-events-auto max-w-[90vw]"
          >
            <div className="w-7 h-7 rounded-full bg-white/[0.08] border border-white/[0.16] flex items-center justify-center text-white shrink-0">
              <Bell className="w-3.5 h-3.5" />
            </div>

            <div className="text-left min-w-0">
              <div className="text-[10px] uppercase tracking-widest text-white/50">
                Reminder
              </div>
              <div className="text-[13px] font-medium text-white truncate max-w-xs">
                {dueReminder.title}
              </div>
            </div>

            <div className="flex items-center gap-1.5 ml-2 shrink-0">
              {onOpenReminders && (
                <button
                  type="button"
                  onClick={onOpenReminders}
                  className="px-2.5 py-1 text-[11px] bg-white/[0.1] border border-white/[0.18] hover:bg-white/[0.18] rounded-xl text-white cursor-pointer transition-colors"
                >
                  View
                </button>
              )}
              {onDismissDueReminder && (
                <button
                  type="button"
                  onClick={onDismissDueReminder}
                  className="px-2 py-1 text-[11px] text-white/55 hover:text-white cursor-pointer transition-colors"
                >
                  Dismiss
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Non-intrusive Action Toast */}
      <div className="w-full flex justify-center pointer-events-none z-40 mt-auto mb-3">
        <AnimatePresence>
          {hudMessages.slice(-1).map((msg) => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.22 }}
              className="px-4 py-1.5 rounded-full liquid-glass-pill text-[11px] text-white/85 flex items-center gap-2 pointer-events-auto max-w-[90vw]"
            >
              <span className="font-medium text-white">{msg.title}</span>
              <span className="text-white/60 truncate">{msg.content}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Bottom Live Transcript / Clean State Subtitle, Waveform & Subtle NEC Signature */}
      <div className="w-full flex flex-col items-center gap-2.5 pointer-events-none z-50 max-w-md mx-auto">
        {liveTranscript ? (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className="px-4 py-2 rounded-full liquid-glass-pill text-[12px] text-white/90 max-w-full truncate"
          >
            &ldquo;{liveTranscript}&rdquo;
          </motion.div>
        ) : (
          <SpeechSubtitleHUD state={state} />
        )}

        {isConnected && (
          <div className="w-32 h-3 flex items-center justify-center opacity-70">
            <VoiceVisualizer
              analyser={analyser}
              outputAnalyser={outputAnalyser}
              isActive={isConnected}
              state={state}
            />
          </div>
        )}

        <NecMark size="xs" className="mt-0.5 text-white/70 opacity-75" />
      </div>
    </div>
  );
}
