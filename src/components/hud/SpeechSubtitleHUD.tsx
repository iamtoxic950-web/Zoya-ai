import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AssistantState } from '../../types';

interface SpeechSubtitleHUDProps {
  state: AssistantState;
}

function getSubtitleForState(state: AssistantState): string | null {
  switch (state) {
    case 'LISTENING':
      return 'Listening...';
    case 'THINKING':
      return 'Thinking...';
    case 'SPEAKING':
      return 'Speaking';
    case 'INTERRUPTED':
      return 'Listening...';
    case 'IDLE':
      return 'Ready';
    case 'CONNECTING':
      return 'Connecting...';
    case 'ERROR':
      return 'Connection interrupted';
    case 'DISCONNECTED':
    default:
      return 'Tap NEC to activate';
  }
}

export const SpeechSubtitleHUD = React.memo(function SpeechSubtitleHUD({ state }: SpeechSubtitleHUDProps) {
  const subtitle = getSubtitleForState(state);

  return (
    <div className="flex flex-col items-center pointer-events-none font-sans">
      <AnimatePresence mode="wait">
        {subtitle && (
          <motion.div
            key={state}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.25 }}
            className="px-4 py-1.5 rounded-full liquid-glass-pill flex items-center gap-2"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full transition-colors ${
                state === 'SPEAKING' || state === 'LISTENING' || state === 'THINKING'
                  ? 'bg-white'
                  : state === 'ERROR'
                  ? 'bg-red-400'
                  : 'bg-white/40'
              }`}
            />
            <span className="text-[12px] tracking-wide text-white/80 whitespace-nowrap">
              {subtitle}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
