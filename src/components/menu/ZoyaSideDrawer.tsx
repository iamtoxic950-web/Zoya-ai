import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  MessageSquare,
  Image as ImageIcon,
  History,
  Brain,
  Bell,
  Settings,
  X,
  Radio
} from 'lucide-react';
import { NavigationTab, ZoyaPersonalityMode } from '../../types';
import { NecMark } from '../NecMark';

interface ZoyaSideDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: NavigationTab;
  onSelectTab: (tab: NavigationTab) => void;
  personalityMode: ZoyaPersonalityMode;
}

const MENU_ITEMS: Array<{
  id: NavigationTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Voice', icon: Radio },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'images', label: 'Images', icon: ImageIcon },
  { id: 'history', label: 'History', icon: History },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'reminders', label: 'Reminders', icon: Bell },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function ZoyaSideDrawer({
  isOpen,
  onClose,
  activeTab,
  onSelectTab,
  personalityMode
}: ZoyaSideDrawerProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px] pointer-events-auto"
          />

          <motion.aside
            initial={{ opacity: 0, x: 32, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 28, scale: 0.97 }}
            transition={{ type: 'spring', damping: 30, stiffness: 320 }}
            aria-label="NEC navigation"
            style={{
              top: 'max(0.75rem, env(safe-area-inset-top))',
              bottom: 'max(0.75rem, env(safe-area-inset-bottom))',
              right: 'max(0.75rem, env(safe-area-inset-right))'
            }}
            className="fixed w-[264px] max-w-[82vw] z-50 rounded-[28px] liquid-glass flex flex-col text-white select-none pointer-events-auto overflow-hidden"
          >
            {/* Minimal Header */}
            <div className="px-5 pt-5 pb-4 flex items-center justify-between">
              <NecMark size="sm" className="text-white" />
              <button
                type="button"
                onClick={onClose}
                className="w-9 h-9 rounded-full bg-white/[0.05] hover:bg-white/[0.12] border border-white/[0.12] flex items-center justify-center text-white/70 hover:text-white transition-colors cursor-pointer"
                aria-label="Close menu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Clean Navigation Links */}
            <nav className="flex-1 overflow-y-auto px-3 py-1 space-y-1 hide-scrollbar">
              {MENU_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectTab(item.id);
                      onClose();
                    }}
                    className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl flex items-center gap-3 transition-all cursor-pointer text-left border ${
                      isActive
                        ? 'bg-white/[0.12] border-white/[0.2] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
                        : 'bg-transparent border-transparent text-white/65 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    <Icon
                      className={`w-[18px] h-[18px] shrink-0 transition-colors ${
                        isActive ? 'text-white' : 'text-white/55'
                      }`}
                    />
                    <span className="text-[13px] font-normal tracking-wide">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* Clean Footer (No login/signup) */}
            <div className="px-5 py-4 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-white/50">
              <span>Mode</span>
              <span className="text-white/80 font-medium">
                {personalityMode === 'Default Zoya' ? 'Default NEC' : personalityMode}
              </span>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
