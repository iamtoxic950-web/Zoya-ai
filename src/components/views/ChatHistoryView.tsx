import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  History,
  MessageSquare,
  Plus,
  Trash2,
  Search,
  Radio,
  Menu,
  ChevronRight,
  Clock,
  Sparkles,
  AlertTriangle
} from 'lucide-react';
import { Conversation } from '../../types';
import { chatHistoryService } from '../../services/ChatHistoryService';

interface ChatHistoryViewProps {
  onBackToVoice: () => void;
  onOpenMenu: () => void;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
}

export function ChatHistoryView({
  onBackToVoice,
  onOpenMenu,
  onSelectConversation,
  onNewChat
}: ChatHistoryViewProps) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  useEffect(() => {
    // Sync with server and local storage
    chatHistoryService.syncWithServer().then((list) => {
      setConversations(list);
      setActiveId(chatHistoryService.getActiveConversationId());
    });

    const unsubscribe = chatHistoryService.subscribe((list) => {
      setConversations(list);
      setActiveId(chatHistoryService.getActiveConversationId());
    });

    return () => unsubscribe();
  }, []);

  const handleOpenConversation = (id: string) => {
    chatHistoryService.setActiveConversationId(id);
    onSelectConversation(id);
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await chatHistoryService.deleteConversation(id);
    setConfirmDeleteId(null);
  };

  const handleClearAll = async () => {
    await chatHistoryService.clearAllConversations();
    setShowClearConfirm(false);
  };

  const filtered = conversations.filter((c) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const titleMatch = c.title.toLowerCase().includes(q);
    const msgMatch = c.messages.some((m) => m.text.toLowerCase().includes(q));
    return titleMatch || msgMatch;
  });

  return (
    <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-md text-white flex flex-col font-sans select-none overflow-hidden">
      {/* Background Ambient Gradient */}
      <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_top,_rgba(255,255,255,0.06)_0%,_transparent_70%)]" />

      {/* Header */}
      <header
        style={{
          paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))'
        }}
        className="relative z-10 pb-3 sm:px-6 sm:pb-3.5 liquid-glass-header flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToVoice}
            className="min-h-[38px] flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-white/[0.15] bg-white/[0.05] text-white/85 hover:text-white hover:border-white/50 transition-colors cursor-pointer text-[10px] tracking-widest uppercase shrink-0"
            title="Return to Voice Interface"
          >
            <Radio className="w-3.5 h-3.5 text-white/80" />
            <span>Voice</span>
          </button>

          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[12px] sm:text-[13px] font-medium tracking-wide text-white/90 truncate">
              History
            </span>
            <span className="text-[9px] px-2 py-0.5 rounded-full border border-white/[0.15] text-white/65 bg-white/[0.05] shrink-0 whitespace-nowrap">
              {conversations.length}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onNewChat}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-full border border-white/[0.15] bg-white/[0.05] text-white/85 hover:text-white hover:border-white/50 text-[10px] tracking-widest uppercase transition-colors cursor-pointer"
            title="Start New Chat"
            aria-label="Start New Chat"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">New Session</span>
          </button>

          <button
            type="button"
            onClick={onOpenMenu}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-full border border-white/[0.15] bg-white/[0.05] text-white/85 hover:text-white hover:border-white/50 text-[10px] tracking-widest uppercase transition-colors cursor-pointer"
            title="Open Menu"
            aria-label="Open Menu"
          >
            <Menu className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Menu</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main
        style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}
        className="relative z-10 flex-1 overflow-y-auto px-4 sm:px-8 py-5 max-w-4xl w-full mx-auto space-y-4"
      >
        {/* Search Bar & Stats */}
        <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
          <div className="relative w-full sm:max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-white/42" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search session archives..."
              className="w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl bg-white/[0.05] border border-white/[0.12] focus:border-white/50 text-xs text-white placeholder:text-white/45 font-sans focus:outline-none transition-colors"
            />
          </div>

          {conversations.length > 0 && (
            <button
              onClick={() => setShowClearConfirm(true)}
              className="self-end sm:self-auto text-[10px] tracking-widest uppercase text-red-400/80 hover:text-red-300 px-3 py-1.5 rounded-lg border border-red-500/20 hover:border-red-500/40 bg-red-950/20 transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear All Archives</span>
            </button>
          )}
        </div>

        {/* Clear All Confirmation Modal */}
        <AnimatePresence>
          {showClearConfirm && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="p-4 rounded-xl border border-red-500/50 bg-red-950/60 text-red-200 text-xs flex items-center justify-between gap-4 backdrop-blur-md"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>Permanently delete all session archives? This action cannot be undone.</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => setShowClearConfirm(false)}
                  className="px-3 py-1 rounded-lg border border-red-400/30 text-red-300 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleClearAll}
                  className="px-3 py-1 rounded-lg bg-red-600 text-white font-bold hover:bg-red-500 cursor-pointer shadow-md"
                >
                  Confirm Delete
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Empty State */}
        {filtered.length === 0 && (
          <div className="h-64 flex flex-col items-center justify-center text-center p-6 border border-white/[0.09] rounded-2xl bg-white/[0.04]">
            <History className="w-10 h-10 text-white/35 mb-3" />
            <h3 className="text-sm font-bold tracking-widest text-white/80 uppercase mb-1">
              {searchQuery ? 'No Matching Archives Found' : 'No Stored Conversations'}
            </h3>
            <p className="text-xs text-white/48 max-w-sm mb-4">
              {searchQuery
                ? 'Try adjusting your search keywords.'
                : 'Conversations across voice and text modes will automatically be stored here.'}
            </p>
            <button
              onClick={onNewChat}
              className="px-4 py-2 rounded-xl border border-white/[0.24] bg-white/[0.05] text-white/90 hover:text-white hover:border-white/40 text-xs tracking-wider uppercase flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Start New Conversation</span>
            </button>
          </div>
        )}

        {/* Conversations List */}
        <div className="space-y-2.5">
          {filtered.map((conv) => {
            const isActive = conv.id === activeId;
            const lastMessage = conv.messages[conv.messages.length - 1];
            const dateStr = new Date(conv.updatedAt).toLocaleDateString([], {
              month: 'short',
              day: 'numeric'
            });
            const timeStr = new Date(conv.updatedAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit'
            });

            return (
              <motion.div
                key={conv.id}
                layout
                onClick={() => handleOpenConversation(conv.id)}
                className={`p-4 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 group ${
                  isActive
                    ? 'liquid-glass border-white/45 shadow-[0_0_20px_rgba(255,255,255,0.09)]'
                    : 'liquid-glass hover:border-white/[0.24]'
                }`}
              >
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <div
                    className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border transition-colors ${
                      isActive
                        ? 'border-white/50 bg-white/[0.14] text-white/90'
                        : 'border-white/[0.12] bg-white/[0.05] text-white/72'
                    }`}
                  >
                    <MessageSquare className="w-4 h-4" />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs sm:text-sm font-bold tracking-wide text-white truncate">
                        {conv.title}
                      </h4>
                      {isActive && (
                        <span className="text-[8px] px-1.5 py-0.5 rounded border border-white/[0.24] bg-white/[0.14] text-white/90 uppercase tracking-widest">
                          Active
                        </span>
                      )}
                    </div>

                    <p className="text-[11px] text-white/45 font-sans truncate mt-0.5">
                      {lastMessage
                        ? `${lastMessage.sender === 'user' ? 'You: ' : 'NEC: '}${lastMessage.text}`
                        : 'Empty conversation session'}
                    </p>

                    <div className="flex items-center gap-3 mt-1.5 text-[9px] text-white/42">
                      <span className="flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" />
                        {dateStr} at {timeStr}
                      </span>
                      <span>·</span>
                      <span>{conv.messages.length} messages</span>
                      <span>·</span>
                      <span className="uppercase tracking-widest">{conv.type} mode</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {confirmDeleteId === conv.id ? (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center gap-1.5 bg-red-950/80 p-1 rounded-lg border border-red-500/50"
                    >
                      <button
                        type="button"
                        onClick={(e) => handleDelete(conv.id, e)}
                        className="min-h-[32px] px-2.5 py-1 text-[10px] uppercase tracking-wider bg-red-600 text-white rounded font-bold hover:bg-red-500 cursor-pointer"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                        }}
                        className="min-h-[32px] px-2 py-1 text-[10px] text-red-300 hover:text-white cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(conv.id);
                      }}
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center p-2 rounded-lg text-white/55 sm:text-white/45 hover:text-red-400 hover:bg-red-950/30 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                      title="Delete Session"
                      aria-label="Delete Session"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}

                  <ChevronRight className="w-4 h-4 text-white/30 group-hover:text-white/80 group-hover:translate-x-0.5 transition-all" />
                </div>
              </motion.div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
