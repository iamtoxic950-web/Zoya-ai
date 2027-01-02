import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Send,
  Radio,
  Plus,
  Volume2,
  VolumeX,
  Menu,
  Sparkles,
  Bot
} from 'lucide-react';
import { Conversation, ChatMessage, ZoyaPersonalityMode } from '../../types';
import { chatHistoryService } from '../../services/ChatHistoryService';
import { settingsService } from '../../services/SettingsService';
import { memoryService } from '../../services/MemoryService';
import { getLocalDeviceId } from '../../services/LocalDeviceStorage';
import { getApiEndpoint, probeBackendHealth, getApiConfigDiagnostics } from '../../config/api';
import { screenPointerController } from '../../services/ScreenPointerController';
import { zoyaAndroid } from '../../services/ZoyaAndroidService';

interface ChatViewProps {
  onBackToVoice: () => void;
  onOpenMenu: () => void;
  personalityMode: ZoyaPersonalityMode;
}

export function ChatView({ onBackToVoice, onOpenMenu, personalityMode }: ChatViewProps) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);

  // Load or create active conversation
  useEffect(() => {
    chatHistoryService.getOrCreateActiveConversation('text').then((conv) => {
      setConversation(conv);
    });

    const unsubscribe = chatHistoryService.subscribe((convs) => {
      const activeId = chatHistoryService.getActiveConversationId();
      const active = convs.find((c) => c.id === activeId);
      if (active) {
        setConversation(active);
      }
    });

    return () => {
      unsubscribe();
      if (currentAudioRef.current) {
        currentAudioRef.current.pause();
        currentAudioRef.current = null;
      }
    };
  }, []);

  // Auto-scroll to bottom on messages change
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation?.messages, isLoading]);

  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend || inputText).trim();
    if (!text || isLoading || !conversation) return;

    setInputText('');
    setIsLoading(true);

    // 1. Add user message locally and to storage
    await chatHistoryService.addMessage(conversation.id, {
      sender: 'user',
      text
    });

    const settings = settingsService.getSettings();

    const historyPayload = conversation.messages
      .filter((m) => typeof m.text === 'string' && m.text.trim() && !m.text.startsWith('Connection glitch:'))
      .slice(-8)
      .map((m) => ({
        sender: m.sender,
        text: m.text.slice(0, 2000)
      }));

    const requestBody = JSON.stringify({
      text,
      personalityMode,
      voiceName: settings.voiceName,
      memories: memoryService.getMemoriesList(),
      includeAudio: settings.autoSpeakChat,
      conversationHistory: historyPayload
    });

    const chatEndpoint = getApiEndpoint('/api/chat');
    const sendChatRequest = () => {
      console.info('[ChatView][ZoyaNet] Dispatching POST /api/chat', {
        endpoint: chatEndpoint,
        diagnostics: getApiConfigDiagnostics()
      });
      return fetch(chatEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Zoya-Device-Id': getLocalDeviceId()
        },
        body: requestBody
      });
    };

    try {
      // 2. Fetch reply from API with one automatic retry on transient 5xx/cold-start glitches
      let response = await sendChatRequest();
      if ([500, 502, 504].includes(response.status)) {
        await new Promise((r) => setTimeout(r, 1200));
        response = await sendChatRequest();
      }

      const rawText = await response.text();
      let parsedBody: any = null;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsedBody = null;
      }

      if (!response.ok) {
        const renderRouting = response.headers.get('x-render-routing') || '';
        const isRenderSuspended =
          response.status === 503 && (renderRouting.includes('suspend') || /service suspended/i.test(rawText));
        const serverDetail =
          typeof parsedBody?.error === 'string' && parsedBody.error.trim()
            ? parsedBody.error.trim()
            : isRenderSuspended
            ? `Backend service (${chatEndpoint}) returned HTTP 503 (Service Suspended). Resume/redeploy Render or update Server URL in Settings.`
            : '';
        console.error('[ChatView][ZoyaNet] HTTP failure:', {
          endpoint: chatEndpoint,
          status: response.status,
          renderRouting,
          bodySnippet: rawText.slice(0, 180)
        });
        throw new Error(serverDetail || `Backend returned HTTP ${response.status} (${chatEndpoint})`);
      }

      if (!parsedBody || typeof parsedBody !== 'object') {
        console.error('[ChatView][ZoyaNet] Invalid non-JSON response:', {
          endpoint: chatEndpoint,
          status: response.status,
          bodySnippet: rawText.slice(0, 180)
        });
        throw new Error(`Invalid non-JSON response from ${chatEndpoint}. Verify Server URL in Settings.`);
      }

      const data = parsedBody;
      const replyText = data.text || "I'm with you—let's keep going.";

      // 3. Add reply to conversation
      const updated = await chatHistoryService.addMessage(conversation.id, {
        sender: 'zoya',
        text: replyText,
        audioBase64: data.audio || undefined
      });

      setConversation(updated);

      // 4. Execute any screen pointer / device tool calls returned by the assistant
      if (Array.isArray(data.toolCalls)) {
        const failureNotes: string[] = [];
        for (const tc of data.toolCalls) {
          if (tc?.name === 'performScreenAction') {
            const res = await screenPointerController.executeAction(tc.args || {});
            if (!res.success) {
              failureNotes.push(`Action failed: ${res.message}`);
            }
          } else if (tc?.name === 'openApp' && tc.args?.appName) {
            const appName = String(tc.args.appName).trim();
            await screenPointerController.showAppLaunchHint(`Open ${appName}`);
            const res = await zoyaAndroid.executeAction({ action: 'OPEN_APP', target: appName });
            if (!res.success) {
              failureNotes.push(`Could not open ${appName}: ${res.message}`);
            }
          } else if (tc?.name === 'openWebsite' && tc.args?.url) {
            const rawUrl = String(tc.args.url).trim();
            let safeUrl = '';
            try {
              const parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
              if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                safeUrl = parsed.toString();
              }
            } catch {
              safeUrl = '';
            }
            if (!safeUrl) {
              failureNotes.push(`Invalid URL: ${rawUrl}`);
            } else {
              await screenPointerController.showAppLaunchHint('Open Link');
              const win = window.open(safeUrl, '_blank');
              if (win === null && !zoyaAndroid.isAndroid()) {
                failureNotes.push(`Browser blocked opening ${safeUrl}.`);
              }
            }
          }
        }
        if (failureNotes.length > 0) {
          const updatedWithError = await chatHistoryService.addMessage(conversation.id, {
            sender: 'zoya',
            text: failureNotes.join(' ')
          });
          setConversation(updatedWithError);
        }
      }

      // 5. If autoSpeakChat is enabled and audio returned, play it
      if (settings.autoSpeakChat && data.audio) {
        playBase64Audio(data.audio, updated.messages[updated.messages.length - 1].id);
      }
    } catch (err: any) {
      console.error('[ChatView][ZoyaNet] Request failed:', {
        endpoint: chatEndpoint,
        error: err?.message || err
      });
      let diagnosticDetail = err?.message || 'Network request failed.';
      if (/failed to fetch|networkerror|load failed|abort/i.test(diagnosticDetail)) {
        const health = await probeBackendHealth(undefined, 4500);
        diagnosticDetail = health.reason;
      }
      await chatHistoryService.addMessage(conversation.id, {
        sender: 'zoya',
        text: `Unable to reach the assistant right now. ${diagnosticDetail}`
      });
    } finally {
      setIsLoading(false);
    }
  };

  const playBase64Audio = (base64Wav: string, messageId: string) => {
    try {
      if (currentAudioRef.current) {
        currentAudioRef.current.pause();
        currentAudioRef.current = null;
      }

      if (playingAudioId === messageId) {
        setPlayingAudioId(null);
        return;
      }

      const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
      currentAudioRef.current = audio;
      setPlayingAudioId(messageId);

      audio.onended = () => {
        setPlayingAudioId(null);
        currentAudioRef.current = null;
      };

      audio.onerror = () => {
        setPlayingAudioId(null);
        currentAudioRef.current = null;
      };

      audio.play().catch(() => {
        setPlayingAudioId(null);
      });
    } catch (e) {
      setPlayingAudioId(null);
    }
  };

  const handleStartNewChat = async () => {
    const newConv = await chatHistoryService.createConversation('New Conversation', 'text');
    setConversation(newConv);
  };

  const quickPrompts = [
    "What can you do as my AI assistant?",
    "Check my upcoming reminders",
    "What do you remember about me?",
    "Tell me an interesting science fact"
  ];

  return (
    <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-md text-white flex flex-col font-sans select-none overflow-hidden">
      {/* Top Ambient Haze */}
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
              {conversation?.title || 'NEC Chat'}
            </span>
            <span className="hidden sm:inline-flex text-[9px] px-2 py-0.5 rounded-full border border-white/[0.15] text-white/65 bg-white/[0.05] shrink-0">
              {personalityMode === 'Default Zoya' ? 'Default NEC' : personalityMode}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleStartNewChat}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-full border border-white/[0.15] bg-white/[0.05] text-white/85 hover:text-white hover:border-white/50 text-[10px] tracking-widest uppercase transition-colors cursor-pointer"
            title="New Chat Session"
            aria-label="New Chat Session"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">New</span>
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

      {/* Messages Scroll Area */}
      <main className="relative z-10 flex-1 overflow-y-auto px-4 sm:px-8 py-6 space-y-4 max-w-4xl w-full mx-auto">
        {conversation?.messages.length === 0 && !isLoading && (
          <div className="h-full flex flex-col items-center justify-center text-center my-8 px-2 sm:px-4">
            <div className="w-12 h-12 rounded-2xl border border-white/[0.16] bg-white/[0.06] flex items-center justify-center text-white/85 mb-4 shadow-[0_0_20px_rgba(255,255,255,0.09)]">
              <Bot className="w-6 h-6" />
            </div>
            <h2 className="text-base sm:text-lg font-bold tracking-[0.22em] text-white uppercase mb-2">
              NEC Text Stream
            </h2>
            <p className="text-xs text-white/55 max-w-md mb-8 tracking-wide">
              Direct text interface connected to NEC, your local memories, and active personality mode.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full max-w-lg">
              {quickPrompts.map((prompt, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSendMessage(prompt)}
                  className="min-h-[44px] p-3 rounded-xl liquid-glass hover:border-white/[0.26] text-left text-[11px] text-white/80 hover:text-white transition-all cursor-pointer flex items-center justify-between group"
                >
                  <span className="truncate">{prompt}</span>
                  <Sparkles className="w-3.5 h-3.5 text-white/35 group-hover:text-white/75 shrink-0 ml-2" />
                </button>
              ))}
            </div>
          </div>
        )}

        {conversation?.messages.map((msg) => {
          const isUser = msg.sender === 'user';

          return (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25 }}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div className="flex items-center gap-2 mb-1 px-1 text-[9px] text-white/48 tracking-widest uppercase">
                {!isUser && (
                  <span className="flex items-center gap-1.5 font-bold text-white/72">
                    <span className="w-1.5 h-1.5 rounded-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.65)]" />
                    NEC
                  </span>
                )}
                {isUser && <span>YOU</span>}
                <span>·</span>
                <span>{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>

              <div
                className={`max-w-[85%] sm:max-w-[75%] rounded-2xl p-3.5 text-xs sm:text-[13px] leading-relaxed select-text ${
                  isUser
                    ? 'bg-white/[0.1] border border-white/[0.2] text-white shadow-[0_0_15px_rgba(255,255,255,0.06)]'
                    : 'bg-white/[0.045] backdrop-blur-xl border border-white/[0.12] text-white shadow-[0_0_20px_rgba(255,255,255,0.06)]'
                }`}
              >
                <div className="whitespace-pre-wrap font-sans tracking-wide">{msg.text}</div>

                {/* Optional Play Voice Button for Zoya Replies */}
                {!isUser && msg.audioBase64 && (
                  <div className="mt-2 pt-2 border-t border-white/[0.09] flex items-center gap-2">
                    <button
                      onClick={() => playBase64Audio(msg.audioBase64!, msg.id)}
                      className="flex items-center gap-1.5 text-[9px] font-mono tracking-widest text-white/72 hover:text-white/90 transition-colors uppercase cursor-pointer"
                    >
                      {playingAudioId === msg.id ? (
                        <>
                          <VolumeX className="w-3 h-3 text-amber-300" />
                          <span className="text-amber-300 font-bold">Stop Voice</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3 h-3" />
                          <span>Play Audio</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          );
        })}

        {/* Thinking Indicator */}
        {isLoading && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-center gap-2.5 p-3 rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/[0.11] text-white/80 text-xs w-fit"
          >
            <span className="w-2 h-2 rounded-full bg-purple-400 animate-ping shadow-[0_0_8px_#c084fc]" />
            <span className="text-[10px] tracking-widest uppercase font-mono">Neural Processing...</span>
          </motion.div>
        )}

        <div ref={messagesEndRef} />
      </main>

      {/* Input Bar */}
      <footer
        style={{
          paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))'
        }}
        className="relative z-10 pt-3 sm:px-6 sm:pt-3.5 liquid-glass-footer"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="max-w-4xl mx-auto flex items-center gap-2"
        >
          <div className="relative flex-1">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Message NEC..."
              disabled={isLoading}
              className="w-full min-h-[44px] bg-white/[0.05] border border-white/[0.15] hover:border-white/[0.28] focus:border-white/50 rounded-xl px-4 py-2.5 text-xs sm:text-sm text-white placeholder:text-white/45 font-sans tracking-wide focus:outline-none focus:shadow-[0_0_15px_rgba(255,255,255,0.12)] transition-all"
            />
          </div>

          <button
            type="submit"
            disabled={!inputText.trim() || isLoading}
            className="w-11 h-11 rounded-xl bg-white/[0.1] border border-white/[0.24] hover:bg-white/[0.16] hover:border-white/40 text-white/90 flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer shadow-[0_0_12px_rgba(255,255,255,0.09)] shrink-0"
            title="Send Message"
            aria-label="Send Message"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </footer>
    </div>
  );
}
