import { useState, useRef, useCallback, useEffect } from 'react';
import { AssistantState } from '../types';
import { GeminiLiveSession } from '../services/GeminiLiveSession';
import { playDeactivationSound, playStateChangeSound } from '../utils/sfx';
import { memoryService } from '../services/MemoryService';
import { reminderService } from '../services/ReminderService';
import { ZoyaNativeBridge, isNativeAndroid } from '../services/ZoyaNativeBridge';
import { zoyaAndroid } from '../services/ZoyaAndroidService';
import { routeCommandIntent } from '../services/CommandRouter';
import { screenPointerController } from '../services/ScreenPointerController';
import { taskPlannerService } from '../services/TaskPlannerService';

export interface HudMessage {
  id: string;
  title: string;
  content: React.ReactNode;
}

export function useVoiceAssistant() {
  const [pipelineStage, setPipelineStage] = useState(-1);
  const [systemLogs, setSystemLogs] = useState<string[]>([]);
  const [isMicActive, setIsMicActive] = useState<boolean>(false);
  const [micWarning, setMicWarning] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [outputAnalyser, setOutputAnalyser] = useState<AnalyserNode | null>(null);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [isTranscriptFinal, setIsTranscriptFinal] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  const activeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const scheduleSafeTimeout = useCallback((fn: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      activeTimersRef.current.delete(timer);
      if (!isMountedRef.current) return;
      fn();
    }, delayMs);
    activeTimersRef.current.add(timer);
    return timer;
  }, []);

  const addSystemLog = useCallback((log: string) => {
    if (!isMountedRef.current) return;
    setSystemLogs(prev => [...prev.slice(-10), log]);
  }, []);

  const [hudMessages, setHudMessages] = useState<HudMessage[]>([]);

  const addHudMessage = useCallback((title: string, content: React.ReactNode, duration = 3000) => {
    if (!isMountedRef.current) return;
    const id = Math.random().toString(36).substring(7);
    setHudMessages(prev => {
      const next = [...prev, { id, title, content }];
      if (next.length > 3) return next.slice(next.length - 3);
      return next;
    });

    scheduleSafeTimeout(() => {
      setHudMessages(prev => prev.filter(msg => msg.id !== id));
    }, duration);
  }, [scheduleSafeTimeout]);

  const [state, setState] = useState<AssistantState>('DISCONNECTED');
  const stateRef = useRef<AssistantState>('DISCONNECTED');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const sessionRef = useRef<GeminiLiveSession | null>(null);
  const isConnectingRef = useRef<boolean>(false);
  const connectionOpIdRef = useRef<number>(0);
  const lastToggleTimestampRef = useRef<number>(0);

  const syncNativeHudState = useCallback((
    stateName: 'listening' | 'thinking' | 'executing' | 'speaking' | 'done' | 'failed' | 'ready',
    statusText?: string,
    subtitle?: string,
    body?: string,
    progress = -1
  ) => {
    if (!isNativeAndroid()) return;
    ZoyaNativeBridge.updateHUDState({
      listening: stateName === 'listening',
      speaking: stateName === 'speaking',
      processing: stateName === 'thinking' || stateName === 'executing',
      stateName,
      statusText,
      subtitle,
      body,
      progress,
    }).catch(() => {});
  }, []);

  const updateAuthoritativeState = useCallback((nextState: AssistantState) => {
    if (!isMountedRef.current) return;
    if (stateRef.current === nextState) return;
    stateRef.current = nextState;
    setState(nextState);
    playStateChangeSound(nextState);

    if (nextState === 'LISTENING') {
      syncNativeHudState('listening', 'Listening', 'Speak in English or Hinglish', 'Listening for your voice...');
    } else if (nextState === 'THINKING') {
      syncNativeHudState('thinking', 'Thinking', 'Reasoning...', 'Analyzing your request...');
    } else if (nextState === 'SPEAKING') {
      syncNativeHudState('speaking', 'Speaking', 'NEC voice active', 'Speaking response...', 100);
    } else if (nextState === 'ERROR') {
      syncNativeHudState('failed', 'Failed', 'Connection interrupted', 'Open NEC or retry connection.', 0);
    } else if (nextState === 'DISCONNECTED' || nextState === 'IDLE') {
      syncNativeHudState('ready', 'Ready', 'Neural Executive Core', 'Ready for commands.', 0);
    }
  }, [syncNativeHudState]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      connectionOpIdRef.current += 1;
      isConnectingRef.current = false;
      for (const timer of activeTimersRef.current) {
        clearTimeout(timer);
      }
      activeTimersRef.current.clear();

      if (sessionRef.current) {
        sessionRef.current.disconnect();
        sessionRef.current = null;
      }
    };
  }, []);

  const handleToolCall = useCallback(async (toolCall: any) => {
    const activeSession = sessionRef.current;
    if (!isMountedRef.current || !activeSession || !activeSession.isCurrentSession()) return;

    console.log("Tool call received:", toolCall);
    const functionResponses = await Promise.all(toolCall.functionCalls.map(async (call: any) => {
      const buildSequence = () => {
        let input = call.name;
        let intent = `Execute ${call.name}`;
        let analysis = "Processing request...";
        let action = "Executing...";
        let success = "Operation Complete";

        if (call.name === 'openApp') {
          input = `Open ${call.args.appName}`;
          intent = "Open Installed Application";
          analysis = "Locating App...";
          action = `Launching ${call.args.appName}`;
          success = "App Launched";
        } else if (call.name === 'openWebsite') {
          input = `Go to ${call.args.url}`;
          intent = "Open Web Browser";
          analysis = "Resolving URL...";
          action = "Opening Tab...";
          success = "Navigation Complete";
        } else if (call.name === 'saveMemory') {
          input = `Remember: ${call.args.content}`;
          intent = "Neural Memory Store";
          analysis = "Writing to Database...";
          action = "Persisting to Cloud & Local Storage...";
          success = "Memory Permanently Saved";
        } else if (call.name === 'getMemories') {
          input = "Querying memory...";
          intent = "Recall Neural Memory";
          analysis = "Scanning Database Records...";
          action = "Decrypting Memory Bank...";
          success = "Memories Retrieved";
        } else if (call.name === 'performScreenAction') {
          const act = String(call.args?.action || 'tap');
          const tgt = call.args?.targetText ? ` ${call.args.targetText}` : '';
          input = `Pointer: ${act}${tgt}`;
          intent = "Screen Pointer Control";
          analysis = "Locating Screen Target...";
          action = `Executing ${act}...`;
          success = "Screen Action Complete";
        }

        return { input, intent, analysis, action, success };
      };

      const seq = buildSequence();
      if (isMountedRef.current && sessionRef.current === activeSession && activeSession.isCurrentSession()) {
        addHudMessage("SYSTEM ACTION", seq.input, 2000);
      }
      syncNativeHudState('executing', 'Executing', seq.intent, seq.input, -1);

      let response: any;
      if (call.name === 'performScreenAction') {
        const res = await screenPointerController.executeAction(call.args || {});
        if (!res.success) {
          response = {
            ...res,
            error: res.message || 'Screen action failed'
          };
        } else {
          response = res;
        }
      } else if (call.name === 'openWebsite') {
        const rawUrl = String(call.args?.url || '').trim();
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
          response = { success: false, error: `Invalid website URL: ${rawUrl || '(empty)'}` };
        } else {
          await screenPointerController.showAppLaunchHint('Open Link');
          const win = window.open(safeUrl, '_blank');
          if (win === null && !isNativeAndroid()) {
            response = { success: false, error: 'Browser blocked opening the new tab.' };
          } else {
            response = { success: true, opened_url: safeUrl };
          }
        }
      } else if (call.name === 'saveMemory') {
        try {
          const content = call.args.content;
          const category = call.args.category || 'general';
          const saved = await memoryService.saveMemory(content, category);
          if (isMountedRef.current && sessionRef.current === activeSession && activeSession.isCurrentSession()) {
            addHudMessage("MEMORY STORED", (
              <div className="text-[10px] text-white/85">
                <div className="font-semibold text-white">SAVED:</div>
                <div className="truncate">{content}</div>
              </div>
            ), 3500);
          }
          response = { success: true, memory_saved: content, id: saved.memory.id };
        } catch(e: any) {
          console.error("Error saving memory:", e);
          response = { success: false, error: e.message || 'Failed to save memory' };
        }
      } else if (call.name === 'getMemories') {
        try {
          const memories = await memoryService.loadAllMemories();
          const memoryList = memories.map(m => m.content);
          if (isMountedRef.current && sessionRef.current === activeSession && activeSession.isCurrentSession()) {
            addHudMessage("MEMORY RETRIEVED", `${memories.length} records found`, 2500);
          }
          response = { success: true, memories: memoryList };
        } catch(e: any) {
          console.error("Error retrieving memories:", e);
          response = { success: false, error: e.message || 'Failed to retrieve memories' };
        }
      } else if ([
        'openApp', 'createReminder', 'showOverlay',
        'hideOverlay', 'readScreenText', 'readScreenSnapshot', 'takeScreenshot',
        'performAccessibilityAction', 'setAlarm', 'openCamera',
        'youtubeSearch', 'openWhatsAppChat', 'openSettingsScreen', 'openNotifications',
        'getDeviceInfo', 'getBatteryStatus',
        'getNetworkStatus', 'readClipboard', 'writeClipboard'
      ].includes(call.name)) {
        // Only dispatch tools that actually exist in FunctionDispatcher.kt
        if (call.name === 'openApp') {
          const appName = String(call.args?.appName || '').trim();
          const lowered = appName.toLowerCase();
          const internalTabs = new Set([
            'settings', 'nec settings', 'chat', 'history',
            'memory', 'memories', 'reminders', 'voice', 'home', 'menu'
          ]);
          if (internalTabs.has(lowered)) {
            response = await screenPointerController.executeAction({ action: 'tap', targetText: appName });
            if (!response.success) {
              response = { ...response, error: response.message || `Could not open ${appName}` };
            }
          } else {
            await screenPointerController.showAppLaunchHint(`Open ${appName}`);
            const actionRes = await zoyaAndroid.executeAction({
              action: 'OPEN_APP',
              target: appName
            });
            response = actionRes.success
              ? {
                  success: true,
                  opened_app: appName,
                  message: actionRes.message
                }
              : {
                  success: false,
                  opened_app: appName,
                  message: actionRes.message,
                  error: actionRes.message || `Could not open ${appName}`
                };
          }
        } else if (call.name === 'createReminder') {
          const title = String(call.args?.title || 'Reminder').trim();
          const scheduledAt = call.args?.time || new Date(Date.now() + 3600000).toISOString();
          let savedLocally = false;
          let saveErr = '';
          try {
            await reminderService.createReminder({
              title,
              datetime: scheduledAt,
              repeat: 'none'
            });
            savedLocally = true;
          } catch (e: any) {
            saveErr = e?.message || 'Failed to save reminder';
          }
          const actionRes = await zoyaAndroid.executeAction({
            action: 'CREATE_REMINDER',
            target: title,
            value: scheduledAt
          });
          if (savedLocally) {
            if (isMountedRef.current && sessionRef.current === activeSession && activeSession.isCurrentSession()) {
              addHudMessage("REMINDER SAVED", `${title}`, 3000);
            }
            response = {
              success: true,
              reminder: `${title} scheduled for ${scheduledAt}`,
              macro: actionRes.success ? actionRes.message : `Saved in NEC (MacroDroid: ${actionRes.message})`
            };
          } else {
            response = {
              success: false,
              error: saveErr || actionRes.message || 'Failed to create reminder'
            };
          }
        } else if (call.name === 'getBatteryStatus') {
          const actionRes = await zoyaAndroid.executeAction({
            action: 'GET_BATTERY_STATUS'
          });
          response = actionRes.success
            ? { success: true, result: actionRes.message }
            : { success: false, error: actionRes.message || 'Failed to read battery status' };
        } else if (!isNativeAndroid()) {
          if (call.name === 'getDeviceInfo') {
            response = { success: true, result: { model: 'Web Client', platform: 'web', osVersion: navigator.userAgent } };
          } else {
            response = { success: false, error: 'Not available on web preview. Requires Android APK.' };
          }
        } else {
          try {
            const res: any = await ZoyaNativeBridge.dispatchFunction({ name: call.name, args: call.args || {} });
            const inner = res?.result ?? res;
            if (typeof inner?.success === 'boolean' && !inner.success) {
              response = {
                success: false,
                error: inner.message || inner.error || `${call.name} failed`,
                result: inner
              };
            } else {
              response = { success: true, result: inner };
            }
          } catch (e: any) {
            console.error(`Android bridge error for ${call.name}:`, e);
            response = { success: false, error: e.message || 'Android bridge error' };
          }
        }
      } else {
        response = { success: false, error: `Tool '${call.name}' is not supported on this build.` };
      }

      scheduleSafeTimeout(() => {
        if (sessionRef.current !== activeSession || !activeSession.isCurrentSession()) return;
        const isSuccess = response?.success === true && !response?.error;
        const needsConfirm = Boolean(response?.requiresConfirmation);
        const titleLabel = needsConfirm ? "CONFIRM REQUIRED" : isSuccess ? "SUCCESS" : "FAILED";
        const bodyText = response?.error || response?.message || seq.success;
        addHudMessage(titleLabel, isSuccess ? (
          <div className="flex flex-col items-center gap-0.5">
             <span>{response?.message || seq.success}</span>
             <span className="text-white">✓</span>
          </div>
        ) : bodyText, needsConfirm ? 4500 : 2500);
        syncNativeHudState(
          isSuccess ? 'done' : 'failed',
          needsConfirm ? 'Confirm Action' : isSuccess ? 'Done' : 'Failed',
          needsConfirm ? 'Waiting for your confirmation' : isSuccess ? seq.intent : 'Action could not complete',
          String(bodyText),
          isSuccess ? 100 : 0
        );
      }, 400);

      return {
        id: call.id,
        name: call.name,
        response: response
      };
    }));

    if (isMountedRef.current && sessionRef.current === activeSession && activeSession.isCurrentSession()) {
      activeSession.sendToolResponse(functionResponses);
    }
  }, [addHudMessage, scheduleSafeTimeout, syncNativeHudState]);

  const requestMicAccess = useCallback(async () => {
    const activeSession = sessionRef.current;
    if (!isMountedRef.current || !activeSession || !activeSession.isCurrentSession()) {
      return false;
    }

    const success = await activeSession.requestMicrophoneAccess();
    if (!isMountedRef.current || sessionRef.current !== activeSession || !activeSession.isCurrentSession()) {
      return false;
    }

    setIsMicActive(success);
    if (success) {
      setMicWarning(null);
      setAnalyser(activeSession.getAnalyser());
      addSystemLog("Microphone stream synchronized.");
    } else {
      setMicWarning(activeSession.micError || 'Microphone access denied');
    }
    return success;
  }, [addSystemLog]);

  const sendTextPrompt = useCallback((text: string) => {
    const activeSession = sessionRef.current;
    if (!isMountedRef.current || !activeSession || !activeSession.isCurrentSession()) return;
    setLiveTranscript(text);
    setIsTranscriptFinal(true);
    addSystemLog(`Command dispatched: "${text}"`);
    activeSession.sendText(text);
  }, [addSystemLog]);

  const toggleConnection = useCallback(async () => {
    if (!isMountedRef.current) return;

    const now = Date.now();
    // Guard against rapid multi-tap race conditions while a connection is already being established
    if (isConnectingRef.current && now - lastToggleTimestampRef.current < 600) {
      return;
    }
    lastToggleTimestampRef.current = now;

    const currentState = stateRef.current;
    if (currentState === 'DISCONNECTED' || currentState === 'ERROR') {
      if (isConnectingRef.current) return;
      isConnectingRef.current = true;
      const opId = ++connectionOpIdRef.current;

      // Always clean up any previous session before creating a new one
      if (sessionRef.current) {
        sessionRef.current.disconnect();
        sessionRef.current = null;
      }

      updateAuthoritativeState('CONNECTING');
      setErrorMsg(null);

      const session = new GeminiLiveSession(
        (newState) => {
          if (
            !isMountedRef.current ||
            connectionOpIdRef.current !== opId ||
            sessionRef.current !== session ||
            !session.isCurrentSession()
          ) {
            return;
          }
          if (newState === 'THINKING') {
            setPipelineStage(1);
            addSystemLog("Processing input & neural reasoning...");
          } else if (newState === 'SPEAKING') {
            setPipelineStage(6);
            addSystemLog("Vocal matrix active.");
          } else if (newState === 'LISTENING' || newState === 'IDLE') {
            setPipelineStage(-1);
            addSystemLog("Neural synapse connected. Awaiting input.");
          } else if (newState === 'INTERRUPTED') {
            setPipelineStage(-1);
            addSystemLog("Response interrupted by user.");
          } else if (newState === 'ERROR' || newState === 'DISCONNECTED') {
            setPipelineStage(-1);
          }
          updateAuthoritativeState(newState);
        },
        handleToolCall,
        (hasMic, micErr) => {
          if (
            !isMountedRef.current ||
            connectionOpIdRef.current !== opId ||
            sessionRef.current !== session
          ) {
            return;
          }
          setIsMicActive(hasMic);
          if (micErr) {
            setMicWarning(micErr);
            addSystemLog(`Mic status: ${micErr}`);
          } else {
            setMicWarning(null);
            if (hasMic) {
              addSystemLog("Microphone online.");
            }
          }
        },
        (transcript, isFinal) => {
          if (
            !isMountedRef.current ||
            connectionOpIdRef.current !== opId ||
            sessionRef.current !== session ||
            !session.isCurrentSession()
          ) {
            return;
          }
          setLiveTranscript(transcript);
          setIsTranscriptFinal(isFinal);
        },
        (runtimeErrMsg) => {
          if (
            !isMountedRef.current ||
            connectionOpIdRef.current !== opId ||
            sessionRef.current !== session
          ) {
            return;
          }
          setErrorMsg(runtimeErrMsg);
          addSystemLog(`Connection alert: ${runtimeErrMsg}`);
        }
      );

      sessionRef.current = session;
      session.initialize();
      setAnalyser(session.getAnalyser());
      setOutputAnalyser(session.getOutputAnalyser());

      try {
        await session.connect();
        if (
          isMountedRef.current &&
          connectionOpIdRef.current === opId &&
          sessionRef.current === session &&
          session.isCurrentSession()
        ) {
          if (session.sessionError) {
            setErrorMsg(session.sessionError);
          } else {
            setErrorMsg(null);
          }
          setIsMicActive(session.isMicActive);
          setMicWarning(session.micError);
          setAnalyser(session.getAnalyser());
          setOutputAnalyser(session.getOutputAnalyser());
        }
      } catch (err: any) {
        console.error("Connection caught:", err);
        if (
          isMountedRef.current &&
          connectionOpIdRef.current === opId &&
          sessionRef.current === session
        ) {
          session.disconnect();
          sessionRef.current = null;
          setIsMicActive(false);
          setAnalyser(null);
          setOutputAnalyser(null);
          setErrorMsg(err.message || 'Connection failed.');
          updateAuthoritativeState('ERROR');
        }
      } finally {
        if (connectionOpIdRef.current === opId) {
          isConnectingRef.current = false;
        }
      }
    } else {
      taskPlannerService.cancelActiveTask();
      connectionOpIdRef.current += 1;
      isConnectingRef.current = false;
      playDeactivationSound();
      if (sessionRef.current) {
        sessionRef.current.disconnect();
        sessionRef.current = null;
      }
      setPipelineStage(-1);
      setIsMicActive(false);
      setAnalyser(null);
      setOutputAnalyser(null);
      updateAuthoritativeState('DISCONNECTED');
    }
  }, [handleToolCall, addSystemLog, updateAuthoritativeState]);

  return {
    hudMessages,
    pipelineStage,
    systemLogs,
    addSystemLog,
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
    outputAnalyser
  };
}
