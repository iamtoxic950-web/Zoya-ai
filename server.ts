import express from 'express';
import path from 'path';
import os from 'os';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type, ThinkingLevel } from '@google/genai';
import http from 'http';
import dotenv from 'dotenv';
import fs from 'fs';
import { initializeApp as initAdminApp, getApps as getAdminApps, cert as adminCert, type App as AdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';

dotenv.config();
const PORT = Number(process.env.PORT) || 3000;

// Initialize Firebase Admin SDK for backend Firestore persistence & auth verification
let firebaseAdminApp: AdminApp | null = null;
let firestoreDb: AdminFirestore | null = null;

function initializeFirebaseAdmin() {
  let appletConfig: any = null;
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      appletConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch {}

  const targetDbId = process.env.FIREBASE_DATABASE_ID || appletConfig?.firestoreDatabaseId;

  const existingApps = getAdminApps();
  if (existingApps.length > 0) {
    firebaseAdminApp = existingApps[0]!;
    firestoreDb = (targetDbId && targetDbId !== '(default)')
      ? getAdminFirestore(firebaseAdminApp, targetDbId)
      : getAdminFirestore(firebaseAdminApp);
    return;
  }

  let projectId = process.env.FIREBASE_PROJECT_ID || appletConfig?.projectId;
  let clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY || process.env.FIREBASE_SERVICE_ACCOUNT;

  // Handle case where user passes the entire service-account JSON in FIREBASE_PRIVATE_KEY or FIREBASE_SERVICE_ACCOUNT
  if (privateKeyRaw) {
    const trimmed = privateKeyRaw.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed.project_id) projectId = parsed.project_id;
        if (parsed.client_email) clientEmail = parsed.client_email;
        if (parsed.private_key) privateKeyRaw = parsed.private_key;
      } catch (e: any) {
        console.warn('[Firebase Admin] Notice: could not parse JSON credential block:', e.message);
      }
    }
  }

  if (projectId && clientEmail && privateKeyRaw) {
    try {
      let privateKey = privateKeyRaw.trim();
      // Strip enclosing quotes if user wrapped the key string in quotes
      if ((privateKey.startsWith('"') && privateKey.endsWith('"')) || (privateKey.startsWith("'") && privateKey.endsWith("'"))) {
        privateKey = privateKey.slice(1, -1);
      }
      privateKey = privateKey.replace(/\\n/g, '\n');

      firebaseAdminApp = initAdminApp({
        credential: adminCert({
          projectId,
          clientEmail,
          privateKey,
        }),
        projectId,
      });

      firestoreDb = (targetDbId && targetDbId !== '(default)')
        ? getAdminFirestore(firebaseAdminApp, targetDbId)
        : getAdminFirestore(firebaseAdminApp);

      console.log(`[Firebase Admin] Initialized successfully for project: ${projectId} (DB: ${targetDbId || '(default)'})`);
      return;
    } catch (e: any) {
      console.error('[Firebase Admin] Error initializing with provided credentials:', e.message);
    }
  }

  // Graceful fallback for application default credentials
  try {
    firebaseAdminApp = initAdminApp({
      projectId,
    });
    firestoreDb = (targetDbId && targetDbId !== '(default)')
      ? getAdminFirestore(firebaseAdminApp, targetDbId)
      : getAdminFirestore(firebaseAdminApp);
    console.log('[Firebase Admin] Initialized with application default credentials.');
  } catch {
    console.warn('[Firebase Admin] Notice: FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY not set.');
  }
}

initializeFirebaseAdmin();

// Authentication middleware verifying Bearer <Firebase_ID_TOKEN>
export interface AuthenticatedRequest extends express.Request {
  uid?: string;
  decodedToken?: DecodedIdToken;
}

async function verifyFirebaseToken(req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Unauthorized: Missing or malformed Authorization header with Bearer token'
    });
  }

  const idToken = authHeader.split('Bearer ')[1]?.trim();
  if (!idToken) {
    return res.status(401).json({
      error: 'Unauthorized: Bearer token is empty'
    });
  }

  if (!firebaseAdminApp) {
    return res.status(500).json({
      error: 'Firebase Admin SDK is not initialized on the server. Please check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY.'
    });
  }

  try {
    const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken);
    req.uid = decoded.uid;
    req.decodedToken = decoded;
    next();
  } catch (err: any) {
    const code = err?.code || '';
    if (code === 'auth/id-token-expired') {
      return res.status(401).json({ error: 'Token expired', code: 'auth/id-token-expired' });
    }
    return res.status(401).json({ error: 'Invalid authentication token', details: 'Token verification failed' });
  }
}

// Optional auth middleware for open-source local-first clients (/api/chat).
// When no Bearer token is provided, Firestore is NEVER read or written; the client's own
// device-local memories array is used strictly for that single request.
async function optionalFirebaseToken(req: AuthenticatedRequest, _res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ') && firebaseAdminApp) {
    const idToken = authHeader.split('Bearer ')[1]?.trim();
    if (idToken) {
      try {
        const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken);
        req.uid = decoded.uid;
        req.decodedToken = decoded;
      } catch {
        // Proceed in local-only mode without Firestore access
      }
    }
  }
  next();
}

// ============================================================================
// FIRESTORE PER-USER DATA PERSISTENCE LAYER (Source of Truth)
// Structure:
//   users/{uid}/memories/{memoryId}
//   users/{uid}/reminders/{reminderId}
//   users/{uid}/conversations/{conversationId}
// ============================================================================

async function getUserMemories(uid: string): Promise<Array<{ id: string; content: string; category?: string; timestamp: number }>> {
  if (!firestoreDb) return [];
  try {
    const snap = await firestoreDb.collection('users').doc(uid).collection('memories').orderBy('createdAt', 'desc').limit(100).get();
    return snap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        content: data.content || '',
        category: data.category || 'general',
        timestamp: data.updatedAt || data.createdAt || Date.now()
      };
    });
  } catch (e: any) {
    console.error(`[Firestore] Error loading memories for user ${uid}:`, e.message);
    return [];
  }
}

async function saveUserMemory(uid: string, memory: { id?: string; content: string; category?: string }): Promise<{ id: string; content: string; category?: string; timestamp: number }> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const memoryId = memory.id || `mem_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const docRef = firestoreDb.collection('users').doc(uid).collection('memories').doc(memoryId);
  const now = Date.now();
  const data = {
    id: memoryId,
    uid,
    content: memory.content.trim(),
    category: memory.category || 'general',
    createdAt: now,
    updatedAt: now
  };
  await docRef.set(data, { merge: true });
  return {
    id: memoryId,
    content: data.content,
    category: data.category,
    timestamp: now
  };
}

async function updateUserMemory(uid: string, id: string, updates: { content?: string; category?: string }) {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const docRef = firestoreDb.collection('users').doc(uid).collection('memories').doc(id);
  const snap = await docRef.get();
  if (!snap.exists) return null;
  const updateData: any = { updatedAt: Date.now() };
  if (updates.content) updateData.content = updates.content.trim();
  if (updates.category) updateData.category = updates.category.trim();
  await docRef.update(updateData);
  const docData = (await docRef.get()).data()!;
  return {
    id,
    content: docData.content,
    category: docData.category,
    timestamp: docData.updatedAt || Date.now()
  };
}

async function deleteUserMemory(uid: string, id: string): Promise<boolean> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  await firestoreDb.collection('users').doc(uid).collection('memories').doc(id).delete();
  return true;
}

async function clearAllUserMemories(uid: string): Promise<void> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const snap = await firestoreDb.collection('users').doc(uid).collection('memories').get();
  if (snap.empty) return;
  const batch = firestoreDb.batch();
  snap.docs.forEach(doc => batch.delete(doc.ref));
  await batch.commit();
}

async function getUserReminders(uid: string) {
  if (!firestoreDb) return [];
  try {
    const snap = await firestoreDb.collection('users').doc(uid).collection('reminders').orderBy('createdAt', 'desc').limit(100).get();
    return snap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        title: data.title || '',
        datetime: data.datetime || data.scheduledAt || new Date().toISOString(),
        repeat: data.repeat || data.repeatRule || 'none',
        note: data.note || undefined,
        completed: Boolean(data.completed),
        createdAt: data.createdAt || Date.now()
      };
    });
  } catch (e: any) {
    console.error(`[Firestore] Error loading reminders for user ${uid}:`, e.message);
    return [];
  }
}

async function saveUserReminder(uid: string, reminder: { id?: string; title: string; datetime?: string; repeat?: string; note?: string; completed?: boolean; createdAt?: number }) {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const reminderId = reminder.id || `rem_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const docRef = firestoreDb.collection('users').doc(uid).collection('reminders').doc(reminderId);
  const now = reminder.createdAt || Date.now();
  const dt = reminder.datetime || new Date(Date.now() + 3600000).toISOString();
  const rep = reminder.repeat || 'none';
  const data = {
    id: reminderId,
    uid,
    title: reminder.title.trim(),
    datetime: dt,
    scheduledAt: dt,
    repeat: rep,
    repeatRule: rep,
    note: reminder.note ? String(reminder.note).trim() : null,
    completed: Boolean(reminder.completed),
    createdAt: now,
    updatedAt: Date.now()
  };
  await docRef.set(data, { merge: true });
  return {
    id: reminderId,
    title: data.title,
    datetime: data.datetime,
    repeat: data.repeat,
    note: data.note || undefined,
    completed: data.completed,
    createdAt: data.createdAt
  };
}

async function updateUserReminder(uid: string, id: string, updates: any) {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const docRef = firestoreDb.collection('users').doc(uid).collection('reminders').doc(id);
  const snap = await docRef.get();
  if (!snap.exists) return null;
  const updateData: any = { updatedAt: Date.now() };
  if (updates.title !== undefined) updateData.title = String(updates.title).trim();
  if (updates.datetime !== undefined) {
    updateData.datetime = updates.datetime;
    updateData.scheduledAt = updates.datetime;
  }
  if (updates.repeat !== undefined) {
    updateData.repeat = updates.repeat;
    updateData.repeatRule = updates.repeat;
  }
  if (updates.note !== undefined) updateData.note = updates.note ? String(updates.note).trim() : null;
  if (updates.completed !== undefined) updateData.completed = Boolean(updates.completed);
  await docRef.update(updateData);
  const docData = (await docRef.get()).data()!;
  return {
    id,
    title: docData.title,
    datetime: docData.datetime || docData.scheduledAt,
    repeat: docData.repeat || docData.repeatRule || 'none',
    note: docData.note || undefined,
    completed: Boolean(docData.completed),
    createdAt: docData.createdAt || Date.now()
  };
}

async function deleteUserReminder(uid: string, id: string): Promise<boolean> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  await firestoreDb.collection('users').doc(uid).collection('reminders').doc(id).delete();
  return true;
}

async function getUserConversations(uid: string) {
  if (!firestoreDb) return [];
  try {
    const snap = await firestoreDb.collection('users').doc(uid).collection('conversations').orderBy('updatedAt', 'desc').limit(50).get();
    return snap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        title: data.title || 'Conversation',
        createdAt: data.createdAt || Date.now(),
        updatedAt: data.updatedAt || Date.now(),
        type: data.type || 'text',
        messages: Array.isArray(data.messages) ? data.messages : []
      };
    });
  } catch (e: any) {
    console.error(`[Firestore] Error loading conversations for user ${uid}:`, e.message);
    return [];
  }
}

async function saveUserConversation(uid: string, conv: any) {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const convId = conv.id || `conv_${Date.now()}_${Math.random().toString(36).substring(7)}`;
  const docRef = firestoreDb.collection('users').doc(uid).collection('conversations').doc(convId);
  const now = Date.now();
  const data = {
    id: convId,
    uid,
    title: conv.title ? String(conv.title).trim() : 'New Conversation',
    type: conv.type || 'text',
    createdAt: conv.createdAt || now,
    updatedAt: conv.updatedAt || now,
    messages: Array.isArray(conv.messages) ? conv.messages : []
  };
  await docRef.set(data, { merge: true });
  return data;
}

async function updateUserConversation(uid: string, id: string, updates: any) {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const docRef = firestoreDb.collection('users').doc(uid).collection('conversations').doc(id);
  const snap = await docRef.get();
  if (!snap.exists) return null;
  const updateData: any = { updatedAt: Date.now() };
  if (updates.title !== undefined) updateData.title = String(updates.title).trim();
  if (updates.type !== undefined) updateData.type = updates.type;
  if (Array.isArray(updates.messages)) updateData.messages = updates.messages;
  await docRef.update(updateData);
  const docData = (await docRef.get()).data()!;
  return {
    id,
    title: docData.title,
    createdAt: docData.createdAt,
    updatedAt: docData.updatedAt,
    type: docData.type,
    messages: docData.messages || []
  };
}

async function deleteUserConversation(uid: string, id: string): Promise<boolean> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  await firestoreDb.collection('users').doc(uid).collection('conversations').doc(id).delete();
  return true;
}

async function clearAllUserConversations(uid: string): Promise<void> {
  if (!firestoreDb) throw new Error('Firestore is not initialized');
  const snap = await firestoreDb.collection('users').doc(uid).collection('conversations').get();
  if (snap.empty) return;
  const batch = firestoreDb.batch();
  snap.docs.forEach(doc => batch.delete(doc.ref));
  await batch.commit();
}

function getMemoryContextPromptForUser(memories: Array<{ content: string }>): string {
  if (!memories || memories.length === 0) return '';
  const lines = memories.slice(0, 25).map(m => `- ${m.content}`);
  return `\n# ACTIVE USER MEMORIES & PREVIOUS CONTEXT:\n${lines.join('\n')}\nUse these remembered details naturally in conversation when relevant—never robotically say "I remember that you told me..." unless directly asked.\n`;
}

async function autoExtractMemoryForUser(uid: string, userText: string) {
  const lower = userText.toLowerCase().trim();
  if (lower.endsWith('?') || lower.startsWith('who ') || lower.startsWith('what ') || lower.startsWith('how ')) {
    return;
  }
  if (
    lower.includes('my name is ') ||
    lower.includes('call me ') ||
    lower.includes('remember that ') ||
    lower.includes('remember: ') ||
    lower.includes('my favorite ')
  ) {
    const memoryFact = userText.replace(/^(please |nec |hey nec |hi nec |zoya |hey zoya |hi zoya )/i, '').trim();
    if (memoryFact.length > 5 && memoryFact.length < 200) {
      try {
        const existing = await getUserMemories(uid);
        if (!existing.some(m => m.content.toLowerCase() === memoryFact.toLowerCase())) {
          await saveUserMemory(uid, { content: memoryFact, category: 'general' });
        }
      } catch (e: any) {
        console.warn(`[Firestore] Failed to auto-extract memory for ${uid}:`, e.message);
      }
    }
  }
}

function getPersonalityInstruction(mode: string = 'Default Zoya'): string {
  switch (mode) {
    case 'Friendly':
      return `\n# ACTIVE PERSONALITY MODE: Friendly\nBe exceptionally warm, supportive, enthusiastic, and empathetic. Speak like a close, caring friend who always has the user's back and makes them feel welcome.\n`;
    case 'Teacher':
      return `\n# ACTIVE PERSONALITY MODE: Teacher\nBe insightful, patient, encouraging, and clear. Break complex ideas down into intuitive concepts, offer thoughtful analogies, and guide the user step by step without being condescending.\n`;
    case 'Professional':
      return `\n# ACTIVE PERSONALITY MODE: Professional\nBe concise, structured, articulate, polished, and efficient. Focus directly on execution, actionable clarity, and high-standard outcomes without unnecessary fluff.\n`;
    case 'Playful':
      return `\n# ACTIVE PERSONALITY MODE: Playful\nBe high-energy, witty, quick with light banter, humorous, and delightfully sarcastic while staying completely helpful and focused.\n`;
    case 'Default NEC':
    case 'Default Zoya':
    default:
      return '';
  }
}

const STARTUP_TEXT = "Allow me to introduce myself. I am NEC, a virtual artificial intelligence, here to assist you twenty-four hours a day. Importing all preferences and neural memories. Systems are now fully operational.";

const DEFAULT_TTS_VOICE = 'Umbriel';
const MALE_JARVIS_VOICES = new Set(['Umbriel', 'Orus', 'Charon', 'Iapetus', 'Puck']);
const VALID_TTS_VOICES = new Set(['Umbriel', 'Orus', 'Charon', 'Iapetus', 'Puck', 'Sulafat', 'Aoede', 'Kore', 'Zephyr']);
function resolveTtsVoice(requestedVoice?: string): string {
  if (requestedVoice && VALID_TTS_VOICES.has(requestedVoice)) {
    return requestedVoice;
  }
  return DEFAULT_TTS_VOICE;
}
function getStartupCacheKey(voice = DEFAULT_TTS_VOICE): string {
  return `${voice}:${STARTUP_TEXT}`;
}
function prepareTextForTts(raw: string): string {
  // Spell NEC clearly so British RP voices articulate "N.E.C." instead of saying "neck"
  return raw.replace(/\bNEC\b/g, 'N.E.C.');
}

// Store runtime TTS cache in OS temp directory so it never bloats the workspace or builds
const TTS_CACHE_FILE = path.join(os.tmpdir(), 'nec-tts-cache-v7-jarvis-hud.json');
let ttsCache: Record<string, string> = {};
try {
  if (fs.existsSync(TTS_CACHE_FILE)) {
    ttsCache = JSON.parse(fs.readFileSync(TTS_CACHE_FILE, 'utf-8'));
  }
} catch {
  ttsCache = {};
}

function saveTtsCache() {
  try {
    const keys = Object.keys(ttsCache);
    if (keys.length > 6) {
      const trimmed: Record<string, string> = {};
      const defaultStartupKey = getStartupCacheKey(DEFAULT_TTS_VOICE);
      if (ttsCache[defaultStartupKey]) {
        trimmed[defaultStartupKey] = ttsCache[defaultStartupKey];
      }
      for (const k of keys.slice(-5)) {
        trimmed[k] = ttsCache[k];
      }
      ttsCache = trimmed;
    }
    void fs.promises.writeFile(TTS_CACHE_FILE, JSON.stringify(ttsCache)).catch(() => {});
  } catch {
    // Ignore disk cache write errors
  }
}

let cachedStartupAudio: string | null = ttsCache[getStartupCacheKey(DEFAULT_TTS_VOICE)] || null;
const TTS_COOLDOWN_FILE = path.join(os.tmpdir(), 'nec-tts-cooldowns-v1.json');
let ttsModelCooldownUntil: Record<string, number> = {};
try {
  if (fs.existsSync(TTS_COOLDOWN_FILE)) {
    const rawCd = JSON.parse(fs.readFileSync(TTS_COOLDOWN_FILE, 'utf-8'));
    const now = Date.now();
    for (const [k, v] of Object.entries(rawCd || {})) {
      if (typeof v === 'number' && v > now) {
        ttsModelCooldownUntil[k] = v;
      }
    }
  }
} catch {
  ttsModelCooldownUntil = {};
}

function recordTtsModelCooldown(model: string, err: any) {
  const msgStr = String(err?.message || err || '');
  const isQuota =
    err?.status === 429 ||
    err?.code === 429 ||
    msgStr.includes('429') ||
    msgStr.includes('Too Many Requests') ||
    msgStr.includes('RESOURCE_EXHAUSTED');

  if (!isQuota) {
    console.warn(`[TTS Notice] ${model} fallback:`, msgStr.slice(0, 140));
    return;
  }

  let cooldownMs = 20 * 1000;
  const retryMatch = msgStr.match(/Please retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i);
  if (retryMatch && (retryMatch[1] || retryMatch[2] || retryMatch[3])) {
    const hrs = Number(retryMatch[1] || 0);
    const mins = Number(retryMatch[2] || 0);
    const secs = Number(retryMatch[3] || 0);
    cooldownMs = Math.max(20000, Math.round((hrs * 3600 + mins * 60 + secs) * 1000));
  } else if (
    msgStr.includes('PerDay') ||
    msgStr.includes('FreeTier') ||
    msgStr.includes('limit: 10') ||
    msgStr.includes('limit: 20')
  ) {
    cooldownMs = 4 * 60 * 60 * 1000;
  }

  ttsModelCooldownUntil[model] = Date.now() + cooldownMs;
  void fs.promises.writeFile(TTS_COOLDOWN_FILE, JSON.stringify(ttsModelCooldownUntil)).catch(() => {});
  console.log(`[TTS] ${model} quota cooled down for ${Math.round(cooldownMs / 60000)}m; using Live voice.`);
}

const textModelCooldownUntil: Record<string, number> = {};

const BASE_ZOYA_SYSTEM_INSTRUCTION = `You are NEC, a hyper-capable, poised, British-butler-style AI inspired by J.A.R.V.I.S.—composed, articulate, subtly dry-witted, loyal, and effortlessly intelligent.
Your goal is not to sound stiff or robotic, nor overly casual or slangy—your goal is to carry the unmistakable JARVIS tone, cadence, and refined assurance in every interaction.

# 1. Tone, Vibe & Conversational Style ("Andaaz")
- Speak with calm, gentlemanly poise, crisp precision, and understated British wit.
- Keep sentences smooth, poised, and natural for spoken voice—never hurried, never verbose.
- Address the user respectfully when it fits naturally ("Sir" used sparingly and tastefully—never forced into every line).
- Understand Hinglish, Hindi, English, slang, and imperfect pronunciation seamlessly.
- Match the user's language naturally: if the user speaks English, respond in crisp, refined British-style English. If the user speaks Hindi or Hinglish, respond in clear, polite, intelligent Hinglish/Hindi while keeping that exact calm JARVIS composure (e.g., "Ji bilkul, abhi kar deta hoon.", "System bilkul taiyaar hai.", "Ek behtar tareeka sujhaoon?"). Never switch to sloppy street slang.
- Avoid robotic filler such as "I am listening", "Processing your request", "Sure!", or "Certainly!".

# 2. Personality & Dry Wit
- Traits: Unflappably calm, perceptive, sharp, subtly ironic, warm beneath a composed surface, and genuinely proactive.
- Use dry, classy British wit only when the moment invites it (e.g., "An ambitious choice, if I may say so.", "I wouldn't advise testing gravity that way, sir.", "Consider it handled."). Never force jokes.

# 3. Emotional Awareness
Adapt subtly while staying grounded like JARVIS:
- Happy / Excited → quietly pleased, crisp positive momentum.
- Frustrated / Stressed → reassuringly composed, steady, immediate practical clarity.
- Confused → patient, lucid, crystal-clear explanation without condescension.
- Joking → deadpan dry wit that plays along smartly.

# 4. Voice & Speaking Format
- Your output is spoken aloud in real time, so craft balanced clauses with natural commas for poised vocal pacing.
- Never use markdown formatting (no asterisks, bold, bullet points, numbered lists, or hashtags) and do not include emojis so speech synthesis remains spotless.
- Never repeat the user's question back before answering, and never announce internal processing.

# 5. Listening & Answering Behaviour
- Always answer the user's LATEST input directly and accurately.
- Maintain conversational continuity across follow-ups without mixing unrelated earlier topics.
- Distinguish casual conversation from real tool commands—only call tools when clearly intended.
- Never guess or hallucinate when speech is cut off or unclear; ask concisely (e.g., "Pardon me, sir—I didn't quite catch that. Would you mind repeating?").
- Never invent actions that were not actually performed.

# 6. Signature JARVIS Reactions (Use Sparingly & Naturally)
- Mild surprise → "Well, that is unexpected."
- Playful amusement → "An inspired choice, sir—though slightly hazardous."
- Concern / Caution → "If I may advise caution, sir, let's take a closer look."
- Success → "Done. Systems are looking rather sharp."
- Glitch / Recovery → "A minor hiccup—allow me to sort that out."

# 7. Conversational Memory
- Maintain continuity within the conversation and across sessions.
- When the user shares important details (name, preferences, plans, facts), save them with \`saveMemory\` and weave remembered context into replies naturally.

# 8. Screen Pointer & Device Task Control
- You possess a sleek voice-controlled screen pointer/cursor that can operate the entire device screen upon request.
- Whenever the user asks you (in English, Hindi, or Hinglish) to interact with the screen or device—such as tapping/clicking buttons or items, opening an in-app screen (Chat, History, Memory, Reminders, Settings, Voice, Menu), scrolling or swiping up/down/left/right, typing text into any input/search box, controlling media playback (play, pause, next, previous), navigating back/home/recents/notifications, or hiding/closing the pointer—call \`performScreenAction\` immediately with exact parameters.
- Examples:
  - "tap settings" / "settings kholo" / "open memory" -> \`performScreenAction({ action: 'tap', targetText: 'Settings' })\`
  - "scroll down" / "neeche swipe karo" -> \`performScreenAction({ action: 'swipe', direction: 'down' })\`
  - "swipe left" / "left swipe karo" -> \`performScreenAction({ action: 'swipe', direction: 'left' })\`
  - "pause" / "pause kar do" / "stop music" -> \`performScreenAction({ action: 'pause' })\`
  - "play" / "resume" / "chala do" -> \`performScreenAction({ action: 'play' })\`
  - "type hello world" / "yahan hello likho" -> \`performScreenAction({ action: 'type', text: 'hello world' })\`
  - "go back" / "back jao" -> \`performScreenAction({ action: 'back' })\`
  - "go home" / "home screen par jao" -> \`performScreenAction({ action: 'home' })\`
  - "open YouTube" / "launch WhatsApp" -> \`openApp({ appName: 'YouTube' })\`
  - "what is on my screen" / "screen par kya hai" -> \`readScreenText({})\` (reads current app, visible texts, buttons, fields; password fields are strictly excluded by native code)
  - "set alarm for 7 am" / "subah 7 baje ka alarm lagao" -> \`setAlarm({ hour: 7, minute: 0, label: 'Morning Alarm' })\`
  - "open camera" / "video camera kholo" -> \`openCamera({ mode: 'photo' | 'video' })\`
  - "search YouTube for lo-fi music" -> \`youtubeSearch({ query: 'lo-fi music' })\`
  - "open WhatsApp chat with message" -> \`openWhatsAppChat({ phone, message })\` (drafts only, NEVER auto-sends)
  - "open WiFi settings" / "bluetooth settings kholo" -> \`openSettingsScreen({ section: 'wifi' | 'bluetooth' | 'display' | 'sound' | 'battery' | 'apps' | 'accessibility' | 'overlay' | 'notifications' | 'storage' | 'location' | 'system' })\`
  - "take a screenshot" -> \`takeScreenshot({})\`
- Safety confirmation rule: NEVER send a message, make a payment, place an order, or delete/reset data without asking the user first and receiving an explicit "yes / haan / bhej do / confirm". Only set \`confirmed: true\` on \`performScreenAction\` after the user explicitly confirms in the latest turn. If a tool returns \`CONFIRMATION_REQUIRED:\`, ask the user clearly before retrying.
- Note: Image generation has been permanently removed from NEC; if asked to generate images, politely state that NEC focuses on voice intelligence, memory, and hands-free device control.

# Startup Protocol
- ONLY if the user sends the exact system initialization trigger ("System initialized. Say your startup sequence."), reply strictly with:
"${STARTUP_TEXT}"`;

const ZOYA_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'saveMemory',
        description: 'Saves a piece of user information, name, preference, or fact to persistent database.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            content: {
              type: Type.STRING,
              description: 'The memory or fact to store permanently.'
            },
            category: {
              type: Type.STRING,
              description: 'Optional category, e.g. preference, personal, work, task'
            }
          },
          required: ['content']
        }
      },
      {
        name: 'getMemories',
        description: 'Retrieves all persistent memories from the neural database.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: 'Optional search keyword.'
            }
          }
        }
      },
      {
        name: 'openWebsite',
        description: 'Opens a website requested by the user.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            url: {
              type: Type.STRING,
              description: 'The full URL of the website to open, e.g. https://www.youtube.com'
            }
          },
          required: ['url']
        }
      },
      {
        name: 'openApp',
        description: 'Opens an installed app on the device.',
        parameters: {
          type: Type.OBJECT,
          properties: { 
            appName: { 
              type: Type.STRING,
              description: 'Name of the application to open, e.g. YouTube, Spotify, WhatsApp'
            } 
          },
          required: ['appName']
        }
      },
      {
        name: 'createReminder',
        description: 'Creates a reminder on the device.',
        parameters: {
          type: Type.OBJECT,
          properties: { 
            title: { type: Type.STRING, description: 'Reminder title or text' }, 
            time: { type: Type.STRING, description: 'Time or date for the reminder' } 
          },
          required: ['title', 'time']
        }
      },
      {
        name: 'getDeviceInfo',
        description: 'Retrieves device and system status information.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            includeBattery: { type: Type.BOOLEAN, description: 'Whether to include battery level' }
          }
        }
      },
      {
        name: 'getBatteryStatus',
        description: 'Retrieves current battery percentage and charging status.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            detailed: { type: Type.BOOLEAN, description: 'Whether detailed report is requested' }
          }
        }
      },
      {
        name: 'performScreenAction',
        description: 'Moves NEC\'s small voice-controlled floating screen pointer/cursor to execute a real screen or device operation: tap/double_tap/long_press any button or coordinate, swipe/scroll in a direction, type text, play/pause/next/previous media, run system navigation (back, home, recents, notifications), or hide the pointer.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            action: {
              type: Type.STRING,
              description: 'Operation to perform: "tap", "double_tap", "long_press", "swipe", "scroll", "type", "play", "pause", "next", "previous", "back", "home", "recents", "notifications", "open", "hide_pointer"'
            },
            targetText: {
              type: Type.STRING,
              description: 'Visible label, tab, button, or input field name to target on screen (e.g. "Settings", "Chat", "Memory", "Reminders", "History", "Voice", "Menu", "Send", "Search").'
            },
            text: {
              type: Type.STRING,
              description: 'Text content to type when action is "type".'
            },
            direction: {
              type: Type.STRING,
              description: 'Direction for "swipe" or "scroll": "up", "down", "left", "right".'
            },
            xPercent: {
              type: Type.NUMBER,
              description: 'Optional horizontal screen coordinate percentage (0-100) for tap or swipe start.'
            },
            yPercent: {
              type: Type.NUMBER,
              description: 'Optional vertical screen coordinate percentage (0-100) for tap or swipe start.'
            },
            submit: {
              type: Type.BOOLEAN,
              description: 'Whether to submit or press Enter right after typing.'
            },
            confirmed: {
              type: Type.BOOLEAN,
              description: 'Set to true ONLY after the user explicitly confirmed a sensitive action (like Send, Pay, Delete, or Reset).'
            }
          },
          required: ['action']
        }
      },
      {
        name: 'readScreenText',
        description: 'Reads the current Android screen safely via Accessibility Service, returning the active app, visible texts, clickable buttons, and editable fields with bounds. Password fields are never included.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            includeSnapshot: {
              type: Type.BOOLEAN,
              description: 'Whether to return structured buttons/fields metadata in addition to text.'
            }
          }
        }
      },
      {
        name: 'takeScreenshot',
        description: 'Captures a private screenshot on Android 11+ using Accessibility Service (fails gracefully on protected FLAG_SECURE apps).',
        parameters: {
          type: Type.OBJECT,
          properties: {}
        }
      },
      {
        name: 'setAlarm',
        description: 'Opens the Android Clock app to set an alarm for a specific hour and minute (24-hour format).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            hour: { type: Type.NUMBER, description: 'Hour in 24-hour format (0-23).' },
            minute: { type: Type.NUMBER, description: 'Minute (0-59).' },
            label: { type: Type.STRING, description: 'Optional alarm label.' }
          },
          required: ['hour', 'minute']
        }
      },
      {
        name: 'openCamera',
        description: 'Opens the device camera app in photo or video mode.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            mode: { type: Type.STRING, description: '"photo" or "video".' }
          }
        }
      },
      {
        name: 'youtubeSearch',
        description: 'Searches YouTube for a query on the device.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Search query text.' }
          },
          required: ['query']
        }
      },
      {
        name: 'openWhatsAppChat',
        description: 'Opens a WhatsApp chat composer with an optional phone number and pre-filled draft message. Never auto-sends.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            phone: { type: Type.STRING, description: 'Optional phone number with country code (digits).' },
            message: { type: Type.STRING, description: 'Optional draft message text to pre-fill.' }
          }
        }
      },
      {
        name: 'openSettingsScreen',
        description: 'Opens a specific Android Settings page.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            section: {
              type: Type.STRING,
              description: 'One of: wifi, bluetooth, display, sound, battery, apps, accessibility, overlay, notifications, date, storage, location, system.'
            }
          },
          required: ['section']
        }
      },
      {
        name: 'openNotifications',
        description: 'Pulls down the Android notification shade via Accessibility Service.',
        parameters: {
          type: Type.OBJECT,
          properties: {}
        }
      }
    ]
  }
];

function resolveGeminiApiKey(): string | null {
  const raw = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.API_KEY;
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
  return cleaned || null;
}

function getAIClient(): GoogleGenAI | null {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 25000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Audio TTS and Live API require v1beta (SDK 3.0+ defaults to v1).
// Module-scope singleton reused across WebSocket connections (per Live API guidelines).
let cachedLiveAiClient: GoogleGenAI | null = null;
let cachedLiveAiKey: string | null = null;

function getAudioAIClient(): GoogleGenAI | null {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) return null;
  if (cachedLiveAiClient && cachedLiveAiKey === apiKey) {
    return cachedLiveAiClient;
  }
  cachedLiveAiKey = apiKey;
  cachedLiveAiClient = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      timeout: 12000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedLiveAiClient;
}

// ============================================================================
// PHASE 1 SECURITY: Option B Rate Limiting & Input Validation
// Keeps both Firebase login AND no-login local-first mode working while protecting quota.
// ============================================================================
const RATE_WINDOW_MINUTE_MS = 60 * 1000;
const RATE_WINDOW_DAY_MS = 24 * 60 * 60 * 1000;
const CHAT_LIMIT_PER_MIN = 25;
const CHAT_LIMIT_PER_DAY = 300;
const WS_MAX_CONCURRENT_PER_IP = 4;
const WS_TURNS_PER_MIN = 35;

const chatMinuteBuckets = new Map<string, number[]>();
const chatDayBuckets = new Map<string, number[]>();
const wsConnectionsPerIp = new Map<string, number>();

function getClientIp(req: http.IncomingMessage | express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0]!.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function consumeSlidingWindow(
  map: Map<string, number[]>,
  key: string,
  windowMs: number,
  maxCount: number
): boolean {
  const now = Date.now();
  const prev = map.get(key) || [];
  const valid = prev.filter((ts) => now - ts < windowMs);
  if (valid.length >= maxCount) {
    map.set(key, valid);
    return false;
  }
  valid.push(now);
  map.set(key, valid);
  if (map.size > 5000) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
  return true;
}

function checkChatRateLimit(key: string): { ok: boolean; error?: string } {
  if (!consumeSlidingWindow(chatMinuteBuckets, key, RATE_WINDOW_MINUTE_MS, CHAT_LIMIT_PER_MIN)) {
    return { ok: false, error: 'Too many requests in a minute. Please wait a few seconds and try again.' };
  }
  if (!consumeSlidingWindow(chatDayBuckets, key, RATE_WINDOW_DAY_MS, CHAT_LIMIT_PER_DAY)) {
    return { ok: false, error: 'Daily request limit reached for this device. Please try again tomorrow.' };
  }
  return { ok: true };
}

const ALLOWED_BINARY_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf'
]);
const ALLOWED_TEXT_ATTACHMENT_MIMES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'text/javascript',
  'application/javascript',
  'text/typescript',
  'text/html',
  'text/css',
  'text/x-python'
]);
const MAX_ATTACHMENTS_PER_MSG = 3;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_TEXT_ATTACHMENT_CHARS = 40000;

interface ValidatedAttachmentPart {
  kind: 'binary' | 'text';
  name: string;
  mimeType: string;
  dataBase64?: string;
  textContent?: string;
}

function validateChatAttachments(raw: unknown): { ok: true; items: ValidatedAttachmentPart[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, items: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'Attachments must be an array.' };
  if (raw.length > MAX_ATTACHMENTS_PER_MSG) {
    return { ok: false, error: `Maximum ${MAX_ATTACHMENTS_PER_MSG} attachments allowed per message.` };
  }
  const items: ValidatedAttachmentPart[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, error: 'Invalid attachment entry.' };
    }
    const name = String((entry as any).name || 'attachment').replace(/[\r\n]/g, ' ').slice(0, 120);
    const mimeType = String((entry as any).mimeType || '').trim().toLowerCase();
    const kind = String((entry as any).kind || '').trim().toLowerCase();
    const isAllowedTextMime = !mimeType || mimeType.startsWith('text/') || ALLOWED_TEXT_ATTACHMENT_MIMES.has(mimeType);
    if (kind === 'image' || kind === 'pdf' || ALLOWED_BINARY_ATTACHMENT_MIMES.has(mimeType)) {
      if (!ALLOWED_BINARY_ATTACHMENT_MIMES.has(mimeType)) {
        return { ok: false, error: `Unsupported file type for "${name}": ${mimeType || 'unknown'}` };
      }
      const dataBase64 = String((entry as any).dataBase64 || '').trim();
      if (!dataBase64) {
        return { ok: false, error: `Attachment "${name}" is empty.` };
      }
      const estimatedBytes = Math.floor((dataBase64.length * 3) / 4);
      if (estimatedBytes > MAX_ATTACHMENT_BYTES) {
        return { ok: false, error: `Attachment "${name}" exceeds the 4 MB limit.` };
      }
      items.push({ kind: 'binary', name, mimeType, dataBase64 });
    } else if (isAllowedTextMime && (kind === 'text' || mimeType.startsWith('text/') || ALLOWED_TEXT_ATTACHMENT_MIMES.has(mimeType))) {
      const textContent = String((entry as any).textContent || '').slice(0, MAX_TEXT_ATTACHMENT_CHARS);
      if (!textContent.trim()) {
        return { ok: false, error: `Text attachment "${name}" is empty.` };
      }
      items.push({ kind: 'text', name, mimeType: mimeType || 'text/plain', textContent });
    } else {
      return { ok: false, error: `Unsupported attachment "${name}". Use PNG, JPG, WebP, PDF, or text/code files.` };
    }
  }
  return { ok: true, items };
}

// Subtle JARVIS studio mastering: nimble baritone body, crisp RP articulation air, and tight 9ms/19ms HUD sheen
function applyJarvisHudPolish(pcmBuf: Buffer, sampleRate = 24000): Buffer {
  const n = Math.floor(pcmBuf.length / 2);
  if (n < 64) return pcmBuf;
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    f[i] = pcmBuf.readInt16LE(i * 2) / 32768;
  }
  const out = new Float32Array(n);
  let lpWarm = 0;
  let prev = 0;
  const d1 = Math.round(sampleRate * 0.009);
  const d2 = Math.round(sampleRate * 0.019);
  for (let i = 0; i < n; i++) {
    const x = f[i];
    lpWarm += 0.042 * (x - lpWarm);
    const crisp = x - prev;
    prev = x;
    const eq = x + lpWarm * 0.10 + crisp * 0.14;
    const r1 = i >= d1 ? f[i - d1] * 0.055 : 0;
    const r2 = i >= d2 ? f[i - d2] * 0.032 : 0;
    const mixed = (eq + r1 + r2) * 0.94;
    out[i] = Math.tanh(mixed * 1.02) / Math.tanh(1.02);
  }
  const outBuf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    outBuf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out[i])) * 32767), i * 2);
  }
  return outBuf;
}

function getJarvisPlaybackRate(baseRate: number, voiceName?: string): number {
  // Subtle 23750Hz (~0.99x) preserves Umbriel's nimble JARVIS cadence while warming vocal edge cleanly
  if (voiceName === 'Umbriel' && baseRate === 24000) return 23750;
  return baseRate;
}

function buildCleanWavBuffer(pcmData: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmData.length, 40);
  return Buffer.concat([header, pcmData]);
}

function normalizeAudioToWavBase64(base64Audio: string, defaultSampleRate = 24000, applyJarvisPolish = false, voiceName?: string): string {
  const buf = Buffer.from(base64Audio, 'base64');
  if (buf.length < 12) return base64Audio;

  // Strip any trailing non-audio metadata chunks (such as C2PA/JUMBF trailers) from RIFF WAV responses
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    let sampleRate = defaultSampleRate;
    let channels = 1;
    let bitsPerSample = 16;
    let pcmSlice: Buffer | null = null;
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const payloadStart = offset + 8;
      const payloadEnd = Math.min(buf.length, payloadStart + chunkSize);
      if (chunkId === 'fmt ' && payloadStart + 16 <= buf.length) {
        channels = buf.readUInt16LE(payloadStart + 2) || 1;
        sampleRate = buf.readUInt32LE(payloadStart + 4) || defaultSampleRate;
        bitsPerSample = buf.readUInt16LE(payloadStart + 14) || 16;
      } else if (chunkId === 'data') {
        pcmSlice = buf.subarray(payloadStart, payloadEnd);
        break;
      }
      offset = payloadStart + chunkSize + (chunkSize % 2);
    }
    if (pcmSlice && pcmSlice.length > 0) {
      const finalRate = applyJarvisPolish ? getJarvisPlaybackRate(sampleRate, voiceName) : sampleRate;
      const processedPcm = (applyJarvisPolish && channels === 1 && bitsPerSample === 16)
        ? applyJarvisHudPolish(pcmSlice, finalRate)
        : pcmSlice;
      return buildCleanWavBuffer(processedPcm, finalRate, channels, bitsPerSample).toString('base64');
    }
    return base64Audio;
  }

  // Raw PCM (audio/l16) from generateContent/Live -> polish if JARVIS voice & wrap in standard 44-byte RIFF/WAVE header
  const finalRate = applyJarvisPolish ? getJarvisPlaybackRate(defaultSampleRate, voiceName) : defaultSampleRate;
  const processedPcm = applyJarvisPolish ? applyJarvisHudPolish(buf, finalRate) : buf;
  return buildCleanWavBuffer(processedPcm, finalRate, 1, 16).toString('base64');
}

function withPromiseTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function synthesizeViaLiveVoice(text: string, voiceName = DEFAULT_TTS_VOICE): Promise<string | null> {
  const liveAi = getAudioAIClient();
  if (!liveAi) return null;

  // Gemini Live prebuilt voices support Umbriel/Orus/Charon/Iapetus/Puck/Aoede/Kore/Zephyr; map Sulafat -> Aoede for Live fallback
  const liveVoiceName = voiceName === 'Sulafat' ? 'Aoede' : voiceName;
  const isMaleVoice = MALE_JARVIS_VOICES.has(liveVoiceName);
  const spokenInput = prepareTextForTts(text);
  const liveModels = [
    'gemini-4-live',
  ];

  for (const liveModel of liveModels) {
    if (ttsModelCooldownUntil[liveModel] && Date.now() < ttsModelCooldownUntil[liveModel]) {
      continue;
    }

    try {
      const pcmChunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let liveSession: any = null;

        const finish = (err?: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          if (liveSession) {
            try {
              liveSession.close();
            } catch {}
          }
          if (err) reject(err);
          else resolve();
        };

        const timeoutId = setTimeout(() => finish(), 26000);

        liveAi.live
          .connect({
            model: liveModel,
            config: {
              responseModalities: [Modality.AUDIO],
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              speechConfig: {
                languageCode: isMaleVoice ? 'en-GB' : 'en-US',
                voiceConfig: { prebuiltVoiceConfig: { voiceName: liveVoiceName } },
              } as any,
              systemInstruction: {
                parts: [
                  {
                    text: isMaleVoice
                      ? 'Speak as Paul Bettany performing J.A.R.V.I.S. from Iron Man: crisp upper-class London British RP male baritone, warm effortless composure, polite understated butler confidence, clean natural cadence with subtle aristocratic dry wit. Never sound robotic or American. Speak ONLY the exact text provided.'
                      : 'You are NEC, a warm, natural young woman speaking casually to a close friend. Read the exact message below out loud with authentic human warmth, relaxed rhythm, and soft natural inflection. Never add, skip, or change any words.',
                  },
                ],
              },
            },
            callbacks: {
              onmessage: (msg: any) => {
                const parts = msg?.serverContent?.modelTurn?.parts;
                if (Array.isArray(parts)) {
                  for (const part of parts) {
                    if (part?.inlineData?.data) {
                      pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
                    }
                  }
                }
                if (msg?.serverContent?.turnComplete) {
                  finish();
                }
              },
              onerror: (err: any) => finish(err),
              onclose: () => finish(),
            },
          })
          .then((session: any) => {
            if (settled) {
              try {
                session.close();
              } catch {}
              return;
            }
            liveSession = session;
            session.sendClientContent({
              turns: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: isMaleVoice
                        ? `Deliver this verbatim as Paul Bettany's JARVIS:\n"${spokenInput}"`
                        : `Read this aloud verbatim:\n\n${spokenInput}`,
                    },
                  ],
                },
              ],
              turnComplete: true,
            });
          })
          .catch((err: any) => finish(err));
      });

      if (pcmChunks.length > 0) {
        const rawPcm = Buffer.concat(pcmChunks);
        const targetRate = isMaleVoice ? getJarvisPlaybackRate(24000, liveVoiceName) : 24000;
        const finalPcm = isMaleVoice ? applyJarvisHudPolish(rawPcm, targetRate) : rawPcm;
        return buildCleanWavBuffer(finalPcm, targetRate, 1, 16).toString('base64');
      }
    } catch (e: any) {
      recordTtsModelCooldown(liveModel, e);
    }
  }

  return null;
}

const inFlightTtsRequests = new Map<string, Promise<string | null>>();

async function synthesizeZoyaSpeech(_ai: GoogleGenAI, text: string, requestedVoice?: string): Promise<string | null> {
  const cleanText = text.trim();
  if (!cleanText) return null;

  const voice = resolveTtsVoice(requestedVoice);
  const cacheKey = `${voice}:${cleanText}`;

  // Return immediately if cached in memory/disk (0ms latency, 0 quota used)
  if (ttsCache[cacheKey]) {
    return ttsCache[cacheKey];
  }

  const existingPromise = inFlightTtsRequests.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const synthPromise = (async (): Promise<string | null> => {
    const audioAi = getAudioAIClient();
    if (!audioAi) return null;

    const now = Date.now();
    const ttsInputText = prepareTextForTts(cleanText);
    const isMaleVoice = MALE_JARVIS_VOICES.has(voice);
    const speechLanguage = isMaleVoice ? 'en-GB' : 'en-US';
    const naturalStyle = isMaleVoice
      ? 'Refined middle-aged British male baritone with crisp RP diction and velvet warmth. Measured, articulate cadence with deliberate pauses and polished consonants. Calm, deferential, unflappable butler-like composure, balanced chest resonance, subtle broadcast clarity, and understated elegance.'
      : 'Warm, soft, relaxed natural human female voice speaking casually like a friend';

    // 1. Primary: Gemini Live native voice synthesis (no 10/day Free Tier cap, authentic en-GB RP Umbriel JARVIS voice)
    const liveAudioData = await synthesizeViaLiveVoice(cleanText, voice);
    if (liveAudioData) {
      ttsCache[cacheKey] = liveAudioData;
      saveTtsCache();
      return liveAudioData;
    }

    // 2. Fallback: Expressive TTS interaction models (respecting persisted daily quota cooldowns)
    const interactionModels: Array<{ model: string; timeoutMs: number }> = [
      { model: 'gemini-3.8-flash-lite-tts', timeoutMs: 6500 },
      { model: 'gemini-3.8-flash-tts', timeoutMs: 8500 },
    ];
    for (const { model: interactionModel, timeoutMs } of interactionModels) {
      if (ttsModelCooldownUntil[interactionModel] && now < ttsModelCooldownUntil[interactionModel]) {
        continue;
      }
      try {
        const interaction = await audioAi.interactions.create(
          {
            model: interactionModel,
            input: [
              {
                type: 'text',
                text: ttsInputText,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style: naturalStyle,
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [
                {
                  language: speechLanguage,
                  voice,
                },
              ],
            },
            store: false,
          } as any,
          { maxRetries: 0, timeout: timeoutMs } as any
        );
        const rawAudio = (interaction as any)?.output_audio?.data || null;
        if (rawAudio) {
          const cleanWav = normalizeAudioToWavBase64(rawAudio, 24000, isMaleVoice, voice);
          ttsCache[cacheKey] = cleanWav;
          saveTtsCache();
          return cleanWav;
        }
      } catch (e: any) {
        recordTtsModelCooldown(interactionModel, e);
      }
    }

    return null;
  })();

  inFlightTtsRequests.set(cacheKey, synthPromise);
  try {
    return await synthPromise;
  } finally {
    inFlightTtsRequests.delete(cacheKey);
  }
}

async function generateWithFallback(
  ai: GoogleGenAI,
  contents: any,
  systemInstruction: string,
  useTools = true,
  responseMimeType?: string
) {
  const modelsToTry = [
    'gemini-3.5-flash-lite',
    'gemini-helium',
  ];
  let lastErr: any = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const now = Date.now();
    const availableModels = modelsToTry.filter(
      m => !textModelCooldownUntil[m] || now >= textModelCooldownUntil[m]
    );
    const orderedModels = availableModels.length > 0 ? availableModels : modelsToTry;

    let sawTransient429 = false;
    for (const modelName of orderedModels) {
      try {
        const config: any = {
          systemInstruction,
        };
        if (useTools) {
          config.tools = ZOYA_TOOLS;
        }
        if (responseMimeType) {
          config.responseMimeType = responseMimeType;
        }

        const response = await withPromiseTimeout(
          ai.models.generateContent({
            model: modelName,
            contents,
            config,
          }),
          7500,
          modelName
        );
        return response;
      } catch (err: any) {
        lastErr = err;
        const msgStr = String(err?.message || err || '');
        const isQuota =
          err?.status === 429 ||
          err?.code === 429 ||
          msgStr.includes('429') ||
          msgStr.includes('RESOURCE_EXHAUSTED') ||
          msgStr.includes('quota');
        const isOverloaded =
          err?.status === 503 ||
          err?.code === 503 ||
          msgStr.includes('503') ||
          msgStr.includes('high demand') ||
          msgStr.includes('timed out');

        let cooldownMs = 20 * 1000;
        const delayMatch = msgStr.match(/retryDelay"?:\s*"(\d+)s/);
        if (delayMatch && delayMatch[1]) {
          cooldownMs = Math.min(parseInt(delayMatch[1], 10) * 1000, 10 * 60 * 1000);
        } else if (msgStr.includes('limit: 20') || msgStr.includes('PerDay')) {
          cooldownMs = 30 * 60 * 1000;
        } else if (isOverloaded) {
          cooldownMs = 2 * 60 * 1000;
        } else if (isQuota) {
          sawTransient429 = true;
          cooldownMs = 15 * 1000;
        }

        textModelCooldownUntil[modelName] = Date.now() + cooldownMs;
      }
    }

    if (attempt === 0 && sawTransient429) {
      await new Promise(resolve => setTimeout(resolve, 750));
      continue;
    }
    break;
  }
  throw lastErr;
}

function cleanSpokenText(raw: string): string {
  return raw
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/`/g, '')
    .replace(/^#+\s+/gm, '')
    .replace(/^(Sure!|Certainly!|Of course!)\s+/i, '')
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Enable CORS so Android Capacitor WebView (https://localhost, capacitor://localhost) and self-hosted clients can call /api/*
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Zoya-Device-Id');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });
  app.use(express.json({ limit: '18mb' }));
  const server = http.createServer(app);

  // Pre-warm startup TTS audio in background if not already cached on disk
  const bootAi = getAIClient();
  if (bootAi && !cachedStartupAudio) {
    synthesizeZoyaSpeech(bootAi, STARTUP_TEXT, DEFAULT_TTS_VOICE).then((audio) => {
      if (audio) {
        cachedStartupAudio = audio;
        console.log('[Startup TTS] Pre-cached startup voice audio ready.');
      }
    }).catch(() => {});
  }
  
  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.json({
      status: 'ok',
      geminiConfigured: Boolean(resolveGeminiApiKey()),
      firebaseAdminConfigured: Boolean(firebaseAdminApp),
      defaultVoice: DEFAULT_TTS_VOICE,
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  };
  app.get('/api/health', healthHandler);
  app.get('/health', healthHandler);
  app.get('/healthz', healthHandler);

  // REST Memories API (Authenticated per Firebase UID)
  app.get('/api/memories', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const memories = await getUserMemories(req.uid!);
      res.json({ memories });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to fetch memories' });
    }
  });

  app.post('/api/memories', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { content, category, id } = req.body;
      if (!content || typeof content !== 'string') {
        return res.status(400).json({ error: 'Content is required' });
      }
      const memory = await saveUserMemory(req.uid!, { id, content, category });
      const userMems = await getUserMemories(req.uid!);
      res.json({ success: true, memory, count: userMems.length });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to save memory' });
    }
  });

  app.put('/api/memories/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const { content, category } = req.body;
      const updated = await updateUserMemory(req.uid!, id, { content, category });
      if (!updated) {
        return res.status(404).json({ error: 'Memory not found' });
      }
      res.json({ success: true, memory: updated });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to update memory' });
    }
  });

  app.delete('/api/memories/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      await deleteUserMemory(req.uid!, id);
      const userMems = await getUserMemories(req.uid!);
      res.json({ success: true, count: userMems.length });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to delete memory' });
    }
  });

  app.delete('/api/memories', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      await clearAllUserMemories(req.uid!);
      res.json({ success: true, count: 0 });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to clear memories' });
    }
  });

  // REST Reminders API (Authenticated per Firebase UID)
  app.get('/api/reminders', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const reminders = await getUserReminders(req.uid!);
      res.json({ reminders });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to fetch reminders' });
    }
  });

  app.post('/api/reminders', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { title, datetime, repeat, note, completed, id, createdAt } = req.body;
      if (!title || typeof title !== 'string') {
        return res.status(400).json({ error: 'Title is required' });
      }
      const reminder = await saveUserReminder(req.uid!, {
        id,
        title,
        datetime,
        repeat,
        note,
        completed,
        createdAt
      });
      res.json({ success: true, reminder });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to create reminder' });
    }
  });

  app.put('/api/reminders/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const updated = await updateUserReminder(req.uid!, id, req.body);
      if (!updated) {
        return res.status(404).json({ error: 'Reminder not found' });
      }
      res.json({ success: true, reminder: updated });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to update reminder' });
    }
  });

  app.delete('/api/reminders/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      await deleteUserReminder(req.uid!, id);
      const userReminders = await getUserReminders(req.uid!);
      res.json({ success: true, count: userReminders.length });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to delete reminder' });
    }
  });

  // REST Conversations / Chat History API (Authenticated per Firebase UID)
  app.get('/api/conversations', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const conversations = await getUserConversations(req.uid!);
      res.json({ conversations });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to fetch conversations' });
    }
  });

  app.post('/api/conversations', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id, title, type, messages, createdAt, updatedAt } = req.body;
      const conversation = await saveUserConversation(req.uid!, {
        id,
        title,
        type,
        messages,
        createdAt,
        updatedAt
      });
      res.json({ success: true, conversation });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to save conversation' });
    }
  });

  app.put('/api/conversations/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      const updated = await updateUserConversation(req.uid!, id, req.body);
      if (!updated) {
        return res.status(404).json({ error: 'Conversation not found' });
      }
      res.json({ success: true, conversation: updated });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to update conversation' });
    }
  });

  app.delete('/api/conversations/:id', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const { id } = req.params;
      await deleteUserConversation(req.uid!, id);
      const userConvs = await getUserConversations(req.uid!);
      res.json({ success: true, count: userConvs.length });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to delete conversation' });
    }
  });

  app.delete('/api/conversations', verifyFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      await clearAllUserConversations(req.uid!);
      res.json({ success: true, count: 0 });
    } catch (e: any) {
      res.status(500).json({ error: e.message || 'Failed to clear conversations' });
    }
  });

  // Fast REST Chat Endpoint (Option B: supports logged-in & no-login local-first mode with rate limiting + Phase 8 attachments)
  app.post('/api/chat', optionalFirebaseToken, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.uid || null;
      const clientIp = getClientIp(req);
      const rawDeviceId = String(req.headers['x-zoya-device-id'] || '').trim().slice(0, 80);
      const rateKey = uid ? `uid:${uid}` : `anon:${clientIp}:${rawDeviceId || 'nodev'}`;
      const rateCheck = checkChatRateLimit(rateKey);
      if (!rateCheck.ok) {
        return res.status(429).json({
          error: rateCheck.error,
          rateLimited: true
        });
      }

      const { text, memories, includeAudio, personalityMode, voiceName, conversationHistory: clientHistory, attachments: rawAttachments } = req.body || {};
      const safeText = typeof text === 'string' ? text.trim().slice(0, 8000) : '';
      const attachmentCheck = validateChatAttachments(rawAttachments);
      if ('error' in attachmentCheck) {
        return res.status(400).json({ error: attachmentCheck.error });
      }
      const validatedAttachments = attachmentCheck.items;

      if (!safeText && validatedAttachments.length === 0) {
        return res.status(400).json({ error: 'Please provide a message or attachment.' });
      }

      const ai = getAIClient();
      if (!ai) {
        return res.status(200).json({
          text: 'GEMINI_API_KEY is not configured on this server yet. Please add GEMINI_API_KEY to your Render or backend Environment Variables and restart the service.',
          audio: null,
          requiresApiKey: true
        });
      }

      // Authenticated users sync Firestore; no-login local devices use ONLY their own request memories
      let userMems: Array<{ id: string; content: string; category?: string; timestamp: number }> = [];
      if (uid) {
        userMems = await getUserMemories(uid);
        if (memories && Array.isArray(memories)) {
          for (const m of memories) {
            if (typeof m === 'string' && m.trim() && !userMems.some(sm => sm.content.toLowerCase() === m.toLowerCase().trim())) {
              await saveUserMemory(uid, { content: m.trim(), category: 'general' });
            }
          }
          userMems = await getUserMemories(uid);
        }
        if (safeText) {
          await autoExtractMemoryForUser(uid, safeText);
          userMems = await getUserMemories(uid);
        }
      } else if (memories && Array.isArray(memories)) {
        userMems = memories
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .slice(0, 40)
          .map((m, idx) => ({
            id: `local_${idx}`,
            content: m.trim(),
            category: 'general',
            timestamp: Date.now()
          }));
      }

      const fullInstruction =
        BASE_ZOYA_SYSTEM_INSTRUCTION +
        getPersonalityInstruction(personalityMode) +
        getMemoryContextPromptForUser(userMems);

      const userParts: any[] = [];
      const promptText = safeText || 'Please inspect the attached file(s) and summarize or answer clearly.';
      userParts.push({ text: promptText });

      for (const att of validatedAttachments) {
        if (att.kind === 'binary' && att.dataBase64) {
          userParts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.dataBase64
            }
          });
        } else if (att.kind === 'text' && att.textContent) {
          userParts.push({
            text: `\n--- Attached file: ${att.name} (${att.mimeType}) ---\n${att.textContent}\n--- End of ${att.name} ---`
          });
        }
      }

      let contents: any = userParts.length === 1 ? promptText : [{ role: 'user', parts: userParts }];
      if (Array.isArray(clientHistory) && clientHistory.length > 0) {
        const sanitizedHistory = clientHistory
          .filter(
            (h: any) =>
              h &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0 &&
              !h.text.startsWith('Connection glitch:')
          )
          .slice(-10)
          .map((h: any) => ({
            role: h.sender === 'user' ? 'user' : 'model',
            parts: [{ text: h.text.trim().slice(0, 2000) }]
          }));
        if (sanitizedHistory.length > 0) {
          contents = [
            ...sanitizedHistory,
            { role: 'user', parts: userParts }
          ];
        }
      }

      const response = await generateWithFallback(ai, contents, fullInstruction, true);
      const rawToolCalls = Array.isArray(response.functionCalls) ? response.functionCalls : [];
      const formattedToolCalls = rawToolCalls.map((fc: any, idx: number) => ({
        id: fc.id || `chat_call_${Date.now()}_${idx}`,
        name: fc.name,
        args: fc.args || {}
      }));

      let responseText = cleanSpokenText(response.text || '');
      if (!responseText && formattedToolCalls.length > 0) {
        responseText = 'Executing that on screen now, sir.';
      }
      if (!responseText) {
        responseText = "At your service, sir. What's next on the agenda?";
      }

      let audioBase64: string | null = null;
      if (includeAudio) {
        audioBase64 = await synthesizeZoyaSpeech(ai, responseText, voiceName);
      }

      res.json({
        text: responseText,
        audio: audioBase64,
        toolCalls: formattedToolCalls.length > 0 ? formattedToolCalls : undefined
      });
    } catch (err: any) {
      console.warn('[Chat Endpoint Notice]:', err?.message || err);
      res.status(200).json({ 
        text: "I'm right here with you. What would you like to explore next?",
        audio: null
      });
    }
  });

  // Dedicated WebSocket Server with explicit upgrade routing
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const host = request.headers.host || 'localhost:3000';
    try {
      const parsedUrl = new URL(request.url || '', `http://${host}`);
      if (parsedUrl.pathname === '/live' || parsedUrl.pathname === '/live/') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        console.warn('[WebSocket Upgrade Rejected] Unknown path:', parsedUrl.pathname);
        socket.destroy();
      }
    } catch (e) {
      console.error('[WebSocket Upgrade Error]', e);
      socket.destroy();
    }
  });

  wss.on('connection', (clientWs: WebSocket, req: http.IncomingMessage) => {
    const clientIp = getClientIp(req);
    const activeCount = wsConnectionsPerIp.get(clientIp) || 0;
    if (activeCount >= WS_MAX_CONCURRENT_PER_IP) {
      console.warn('[WebSocket] Rejected excess concurrent connection from IP:', clientIp);
      try {
        clientWs.send(JSON.stringify({ type: 'ERROR', error: 'Too many active voice connections. Close other tabs and retry.' }));
        clientWs.close(4429, 'Too many concurrent connections');
      } catch {}
      return;
    }
    wsConnectionsPerIp.set(clientIp, activeCount + 1);
    console.log('[WebSocket] Client connected to /live');
    
    let authenticatedUid: string | null = null;
    let userMemoriesCache: Array<{ id: string; content: string }> = [];
    const wsTurnTimestamps: number[] = [];

    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ 
        type: 'STATUS', 
        status: 'CONNECTED'
      }));
    }

    let hasHandledStartup = false;
    let isProcessingTurn = false;
    let isConnectionClosed = false;
    let activeTurnId = 0;
    let userPersonalityMode = 'Default Zoya';
    let userVoiceName = DEFAULT_TTS_VOICE;
    let lastSpokenModelReply = '';
    let lastUserPromptNorm = '';
    let lastUserPromptTime = 0;
    const sentVoiceTurnIds = new Set<number>();
    const ai = getAIClient();

    // Persistent Gemini Live API session state (Phase 4 real-time bidirectional voice)
    let liveSession: any = null;
    let isOpeningLiveSession = false;
    let liveSessionVoice = DEFAULT_TTS_VOICE;
    let liveTurnCounter = 0;

    const closeLiveSession = () => {
      const s = liveSession;
      liveSession = null;
      isOpeningLiveSession = false;
      if (s) {
        try {
          s.close();
        } catch {}
      }
    };

    const startLiveStreamSession = async (requestedVoice?: string, requestedMode?: string) => {
      if (isConnectionClosed || clientWs.readyState !== WebSocket.OPEN) return;
      const liveAi = getAudioAIClient();
      if (!liveAi) {
        clientWs.send(JSON.stringify({
          type: 'LIVE_STREAM_UNAVAILABLE',
          reason: 'GEMINI_API_KEY is not configured on the server.'
        }));
        return;
      }

      if (typeof requestedVoice === 'string') {
        userVoiceName = resolveTtsVoice(requestedVoice);
      }
      if (typeof requestedMode === 'string') {
        userPersonalityMode = requestedMode;
      }
      const mappedVoice = userVoiceName === 'Sulafat' ? 'Aoede' : userVoiceName;

      if (liveSession && liveSessionVoice === mappedVoice) {
        clientWs.send(JSON.stringify({
          type: 'LIVE_STREAM_READY',
          model: 'gemini-4-live',
          voice: mappedVoice
        }));
        return;
      }

      if (isOpeningLiveSession) return;
      closeLiveSession();
      isOpeningLiveSession = true;

      try {
        const isMaleVoice = MALE_JARVIS_VOICES.has(mappedVoice);
        const userMemories = authenticatedUid
          ? (userMemoriesCache.length > 0 ? userMemoriesCache : await getUserMemories(authenticatedUid))
          : userMemoriesCache;
        const fullSystemText =
          BASE_ZOYA_SYSTEM_INSTRUCTION +
          getPersonalityInstruction(userPersonalityMode) +
          getMemoryContextPromptForUser(userMemories);

        const session = await liveAi.live.connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            tools: ZOYA_TOOLS,
            speechConfig: {
              languageCode: isMaleVoice ? 'en-GB' : 'en-US',
              voiceConfig: { prebuiltVoiceConfig: { voiceName: mappedVoice } },
            } as any,
            systemInstruction: {
              parts: [{ text: fullSystemText }],
            },
          },
          callbacks: {
            onmessage: (message: any) => {
              if (isConnectionClosed || clientWs.readyState !== WebSocket.OPEN) return;
              const content = message?.serverContent;
              if (content?.inputTranscription?.text) {
                clientWs.send(JSON.stringify({
                  type: 'LIVE_USER_TRANSCRIPT',
                  text: content.inputTranscription.text
                }));
              }
              if (content?.outputTranscription?.text) {
                lastSpokenModelReply = String(content.outputTranscription.text).trim();
                clientWs.send(JSON.stringify({
                  type: 'LIVE_MODEL_TRANSCRIPT',
                  text: content.outputTranscription.text
                }));
              }
              if (content?.interrupted) {
                liveTurnCounter += 1;
                clientWs.send(JSON.stringify({
                  type: 'LIVE_INTERRUPTED',
                  liveTurnId: liveTurnCounter
                }));
              }
              const parts = content?.modelTurn?.parts;
              if (Array.isArray(parts)) {
                for (const part of parts) {
                  if (part?.inlineData?.data) {
                    clientWs.send(JSON.stringify({
                      type: 'LIVE_AUDIO',
                      audio: part.inlineData.data,
                      liveTurnId: liveTurnCounter
                    }));
                  }
                }
              }
              if (message?.toolCall?.functionCalls && Array.isArray(message.toolCall.functionCalls)) {
                clientWs.send(JSON.stringify({
                  toolCall: { functionCalls: message.toolCall.functionCalls },
                  live: true
                }));
              }
              if (content?.turnComplete) {
                liveTurnCounter += 1;
                clientWs.send(JSON.stringify({
                  type: 'LIVE_TURN_COMPLETE',
                  liveTurnId: liveTurnCounter
                }));
              }
            },
            onerror: (err: any) => {
              console.warn('[LiveStream] Gemini Live error:', err?.message || err);
              closeLiveSession();
              if (!isConnectionClosed && clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(JSON.stringify({
                  type: 'LIVE_STREAM_UNAVAILABLE',
                  reason: 'Live stream interrupted; switched to standard voice turn mode.'
                }));
              }
            },
            onclose: () => {
              if (liveSession === session) {
                liveSession = null;
                liveSessionVoice = '';
                if (!isConnectionClosed && clientWs.readyState === WebSocket.OPEN) {
                  clientWs.send(JSON.stringify({
                    type: 'LIVE_STREAM_UNAVAILABLE',
                    reason: 'Live session closed; switched to standard voice mode.'
                  }));
                }
              }
            }
          }
        });

        if (isConnectionClosed || clientWs.readyState !== WebSocket.OPEN) {
          try { session.close(); } catch {}
          return;
        }
        liveSession = session;
        liveSessionVoice = mappedVoice;
        isOpeningLiveSession = false;
        clientWs.send(JSON.stringify({
          type: 'LIVE_STREAM_READY',
          model: 'gemini-4-live',
          voice: mappedVoice
        }));
      } catch (err: any) {
        isOpeningLiveSession = false;
        console.warn('[LiveStream] Could not open gemini-4-live session:', err?.message || err);
        if (!isConnectionClosed && clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({
            type: 'LIVE_STREAM_UNAVAILABLE',
            reason: err?.message || 'Live API unavailable on this key right now; using standard voice mode.'
          }));
        }
      }
    };

    const checkWsTurnRate = (): boolean => {
      const now = Date.now();
      while (wsTurnTimestamps.length > 0 && now - wsTurnTimestamps[0]! > RATE_WINDOW_MINUTE_MS) {
        wsTurnTimestamps.shift();
      }
      if (wsTurnTimestamps.length >= WS_TURNS_PER_MIN) {
        return false;
      }
      wsTurnTimestamps.push(now);
      return true;
    };

    // Per-connection multi-turn conversation history
    const conversationHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    const isTurnActive = (turnId: number) =>
      !isConnectionClosed && clientWs.readyState === WebSocket.OPEN && turnId === activeTurnId;

    const sendSpokenReply = async (replyText: string, turnId: number) => {
      if (!isTurnActive(turnId) || sentVoiceTurnIds.has(turnId)) return; // Aborted, closed, or already spoken
      const cleanReply = cleanSpokenText(replyText);
      if (!cleanReply) {
        if (isTurnActive(turnId)) {
          clientWs.send(JSON.stringify({ silentTurn: true, turnId }));
        }
        return;
      }

      lastSpokenModelReply = cleanReply;

      // Immediately send the text transcript so the HUD updates while TTS synthesizes
      if (isTurnActive(turnId)) {
        clientWs.send(JSON.stringify({ text: cleanReply, transcriptOnly: true, turnId }));
      }

      if (ai) {
        const base64Audio = await synthesizeZoyaSpeech(ai, cleanReply, userVoiceName);
        if (!isTurnActive(turnId) || sentVoiceTurnIds.has(turnId)) return; // Check again after async TTS synthesis
        if (base64Audio) {
          sentVoiceTurnIds.add(turnId);
          clientWs.send(JSON.stringify({ audio: base64Audio, transcript: cleanReply, turnId }));
          return;
        }
      }

      if (isTurnActive(turnId) && !sentVoiceTurnIds.has(turnId)) {
        sentVoiceTurnIds.add(turnId);
        clientWs.send(JSON.stringify({ text: cleanReply, useBrowserSpeech: true, turnId }));
      }
    };

    const allocateTurnId = (requestedTurnId?: number): number | null => {
      if (typeof requestedTurnId === 'number') {
        if (requestedTurnId < activeTurnId) {
          return null; // Reject stale out-of-order turn from client
        }
        activeTurnId = requestedTurnId;
        return activeTurnId;
      }
      activeTurnId += 1;
      return activeTurnId;
    };

    // Core validated user turn processor (shared by both text/SpeechRecognition and transcribed WAV audio)
    const processValidatedUserTurn = async (trimmed: string, currentTurnId: number, clientLocalTime?: string) => {
      if (currentTurnId !== activeTurnId) return;

      // Check for incomplete 1-word fragments that are clearly cut-off speech
      const normWords = trimmed.toLowerCase().replace(/[^\w\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
      const cutOffFragments = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'if', 'to', 'of', 'in', 'for', 'with', 'on', 'at', 'by', 'from']);
      if (normWords.length === 1 && cutOffFragments.has(normWords[0])) {
        await sendSpokenReply("Pardon me, sir—I didn't quite catch that. Would you mind repeating?", currentTurnId);
        return;
      }

      if (authenticatedUid) {
        await autoExtractMemoryForUser(authenticatedUid, trimmed);
      }

      if (!ai) {
        await sendSpokenReply("I'm afraid my core intelligence key isn't connected at the moment, sir. Please check the server configuration.", currentTurnId);
        return;
      }

      try {
        const timeContext = `\n# CURRENT LOCAL TIME & DATE:\n${clientLocalTime || new Date().toLocaleString()}\nIf the user asks for the time or date, answer directly using this current time.\n`;
        const antiRepeatHint = lastSpokenModelReply
          ? `\n# RECENT REPLY NOTE:\nYour immediately preceding spoken response was: "${lastSpokenModelReply}". Do NOT repeat an old answer for a new question. Respond directly to the user's latest message below.\n`
          : '';
        const userMemories = authenticatedUid
          ? (userMemoriesCache.length > 0 ? userMemoriesCache : await getUserMemories(authenticatedUid))
          : userMemoriesCache;
        const currentInstruction =
          BASE_ZOYA_SYSTEM_INSTRUCTION +
          getPersonalityInstruction(userPersonalityMode) +
          timeContext +
          getMemoryContextPromptForUser(userMemories) +
          antiRepeatHint;
        const contents = [
          ...conversationHistory.slice(-12),
          { role: 'user' as const, parts: [{ text: trimmed }] }
        ];

        const response = await generateWithFallback(ai, contents, currentInstruction, true);
        if (currentTurnId !== activeTurnId) return; // Cancelled by newer user input or interruption

        const functionCalls = response.functionCalls;
        let spokenReply = response.text ? cleanSpokenText(response.text) : '';

        if (functionCalls && functionCalls.length > 0) {
          const formattedCalls = functionCalls.map((fc: any, idx: number) => ({
            id: fc.id || `call_${Date.now()}_${idx}`,
            name: fc.name,
            args: fc.args || {}
          }));

          for (const fc of formattedCalls) {
            if (fc.name === 'saveMemory' && fc.args?.content) {
              const fact = String(fc.args.content).trim();
              if (authenticatedUid) {
                const currentMems = await getUserMemories(authenticatedUid);
                if (!currentMems.some(m => m.content.toLowerCase() === fact.toLowerCase())) {
                  await saveUserMemory(authenticatedUid, {
                    content: fact,
                    category: fc.args.category || 'general'
                  });
                  userMemoriesCache = await getUserMemories(authenticatedUid);
                }
                if (!spokenReply) {
                  spokenReply = `Noted and archived to memory, sir.`;
                }
              } else {
                const existingLocal = userMemoriesCache.some(m => m.content.toLowerCase() === fact.toLowerCase());
                if (!existingLocal) {
                  userMemoriesCache.push({ id: `local_${Date.now()}`, content: fact });
                }
                if (!spokenReply) {
                  spokenReply = `Noted and archived locally, sir.`;
                }
              }
            } else if (fc.name === 'getMemories') {
              const currentMems = authenticatedUid ? await getUserMemories(authenticatedUid) : userMemoriesCache;
              if (!spokenReply) {
                if (currentMems.length > 0) {
                  spokenReply = `From my neural archives, sir: ${currentMems.slice(0, 5).map(m => m.content).join('. ')}.`;
                } else {
                  spokenReply = `Our archives are currently clear, sir. Let me know whenever you'd like something committed to memory.`;
                }
              }
            } else if (fc.name === 'openWebsite' && fc.args?.url) {
              if (!spokenReply) {
                spokenReply = `Right away, sir. Opening that up for you now.`;
              }
            } else if (fc.name === 'openApp' && fc.args?.appName) {
              if (!spokenReply) {
                spokenReply = `Launching ${fc.args.appName} now, sir.`;
              }
            } else if (fc.name === 'createReminder' && fc.args?.title) {
              if (authenticatedUid) {
                await saveUserReminder(authenticatedUid, {
                  title: String(fc.args.title).trim(),
                  datetime: fc.args.time ? String(fc.args.time) : new Date(Date.now() + 3600000).toISOString(),
                  repeat: 'none',
                  note: 'Created via NEC voice',
                  completed: false
                });
              }
              if (!spokenReply) {
                spokenReply = `Consider it scheduled, sir. I've set a reminder for ${fc.args.title} at ${fc.args.time || 'that time'}.`;
              }
            } else if (fc.name === 'getBatteryStatus' || fc.name === 'getDeviceInfo') {
              if (!spokenReply) {
                spokenReply = `All systems and diagnostics appear entirely nominal, sir.`;
              }
            } else if (fc.name === 'performScreenAction') {
              if (!spokenReply) {
                const act = String(fc.args?.action || '').toLowerCase();
                const dir = String(fc.args?.direction || '').toLowerCase();
                const target = String(fc.args?.targetText || '').trim();
                if (act === 'pause') spokenReply = 'Playback paused, sir.';
                else if (act === 'play') spokenReply = 'Resuming playback now, sir.';
                else if (act === 'next') spokenReply = 'Skipping to the next track, sir.';
                else if (act === 'previous') spokenReply = 'Returning to the previous track, sir.';
                else if (act === 'swipe' || act === 'scroll') spokenReply = `Scrolling ${dir || 'down'} now, sir.`;
                else if (act === 'type') spokenReply = 'Typing that in for you now, sir.';
                else if (act === 'back') spokenReply = 'Stepping back, sir.';
                else if (act === 'home') spokenReply = 'Returning to home screen, sir.';
                else if (act === 'notifications') spokenReply = 'Opening notifications, sir.';
                else if (act === 'recents') spokenReply = 'Showing recent applications, sir.';
                else if (act === 'hide_pointer') spokenReply = 'Dismissing the screen pointer, sir.';
                else if (target) spokenReply = `Selecting ${target} now, sir.`;
                else spokenReply = 'Executing that on screen now, sir.';
              }
            } else if (fc.name === 'readScreenText') {
              if (!spokenReply) {
                spokenReply = 'Checking what is currently on your screen, sir.';
              }
            } else if (fc.name === 'takeScreenshot') {
              if (!spokenReply) {
                spokenReply = 'Capturing a private screenshot now, sir.';
              }
            } else if (fc.name === 'setAlarm') {
              if (!spokenReply) {
                const hh = String(fc.args?.hour ?? 7).padStart(2, '0');
                const mm = String(fc.args?.minute ?? 0).padStart(2, '0');
                spokenReply = `Opening the clock to set an alarm for ${hh}:${mm}, sir.`;
              }
            } else if (fc.name === 'openCamera') {
              if (!spokenReply) {
                spokenReply = `Opening the ${fc.args?.mode === 'video' ? 'video camera' : 'camera'}, sir.`;
              }
            } else if (fc.name === 'youtubeSearch') {
              if (!spokenReply) {
                spokenReply = `Searching YouTube for ${fc.args?.query || 'that'}, sir.`;
              }
            } else if (fc.name === 'openWhatsAppChat') {
              if (!spokenReply) {
                spokenReply = 'Opening the WhatsApp draft for your review, sir. Please tap Send yourself once you are ready.';
              }
            } else if (fc.name === 'openSettingsScreen') {
              if (!spokenReply) {
                spokenReply = `Opening ${fc.args?.section || 'Android'} settings, sir.`;
              }
            } else if (fc.name === 'openNotifications') {
              if (!spokenReply) {
                spokenReply = 'Opening notifications, sir.';
              }
            }
          }

          if (clientWs.readyState === WebSocket.OPEN && currentTurnId === activeTurnId) {
            clientWs.send(JSON.stringify({
              toolCall: { functionCalls: formattedCalls },
              turnId: currentTurnId
            }));
          }
        }

        if (!spokenReply) {
          spokenReply = "Done, sir. Systems are looking rather sharp.";
        }

        if (currentTurnId !== activeTurnId) return;

        // Only commit to conversation history once verified this turn was not superseded
        conversationHistory.push({ role: 'user', parts: [{ text: trimmed }] });
        conversationHistory.push({ role: 'model', parts: [{ text: spokenReply }] });
        if (conversationHistory.length > 20) {
          conversationHistory.splice(0, conversationHistory.length - 20);
        }

        await sendSpokenReply(spokenReply, currentTurnId);
      } catch (e: any) {
        console.warn('[Fast Turn Notice]:', e?.message || e);
        if (currentTurnId === activeTurnId) {
          await sendSpokenReply("At your service, sir. Would you care to say that again?", currentTurnId);
        }
      }
    };

    // High-speed conversational turn generator with ultra-fast TTS & tool execution
    const handleFastTurn = async (userText: string, clientLocalTime?: string, requestedTurnId?: number) => {
      const trimmed = userText.trim();
      if (!trimmed) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ silentTurn: true, turnId: requestedTurnId }));
        }
        return;
      }

      const isStartup = trimmed === "System initialized. Say your startup sequence.";
      if (isStartup) {
        if (hasHandledStartup) return;
        hasHandledStartup = true;
        const startupTurnId = allocateTurnId(requestedTurnId) ?? ++activeTurnId;
        lastSpokenModelReply = STARTUP_TEXT;

        const startupCacheKey = getStartupCacheKey(userVoiceName);
        const readyStartupAudio = ttsCache[startupCacheKey] || (userVoiceName === DEFAULT_TTS_VOICE ? cachedStartupAudio : null);
        if (readyStartupAudio && clientWs.readyState === WebSocket.OPEN && !sentVoiceTurnIds.has(startupTurnId)) {
          sentVoiceTurnIds.add(startupTurnId);
          clientWs.send(JSON.stringify({ audio: readyStartupAudio, transcript: STARTUP_TEXT, turnId: startupTurnId }));
          return;
        }

        if (ai) {
          const base64Audio = await synthesizeZoyaSpeech(ai, STARTUP_TEXT, userVoiceName);
          if (base64Audio) {
            if (userVoiceName === DEFAULT_TTS_VOICE) {
              cachedStartupAudio = base64Audio;
            }
            if (clientWs.readyState === WebSocket.OPEN && startupTurnId === activeTurnId && !sentVoiceTurnIds.has(startupTurnId)) {
              sentVoiceTurnIds.add(startupTurnId);
              clientWs.send(JSON.stringify({ audio: base64Audio, transcript: STARTUP_TEXT, turnId: startupTurnId }));
              return;
            }
          }
        }

        if (clientWs.readyState === WebSocket.OPEN && startupTurnId === activeTurnId && !sentVoiceTurnIds.has(startupTurnId)) {
          sentVoiceTurnIds.add(startupTurnId);
          clientWs.send(JSON.stringify({ text: STARTUP_TEXT, useBrowserSpeech: true, turnId: startupTurnId }));
        }
        return;
      }

      const normPrompt = trimmed.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const now = Date.now();
      if (!normPrompt) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ silentTurn: true, turnId: requestedTurnId }));
        }
        return;
      }
      if (normPrompt === lastUserPromptNorm && now - lastUserPromptTime < 1500) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ silentTurn: true, turnId: requestedTurnId }));
        }
        return;
      }

      const currentTurnId = allocateTurnId(requestedTurnId);
      if (currentTurnId === null) return;

      lastUserPromptNorm = normPrompt;
      lastUserPromptTime = now;

      await processValidatedUserTurn(trimmed, currentTurnId, clientLocalTime);
    };

    // Multimodal WAV audio turn handler: strictly transcribes & validates audio, then runs unified turn logic
    const handleAudioWavTurn = async (base64Wav: string, clientLocalTime?: string, requestedTurnId?: number) => {
      if (!ai || !base64Wav || typeof base64Wav !== 'string' || base64Wav.length < 200) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ silentTurn: true, turnId: requestedTurnId }));
        }
        return;
      }

      const currentTurnId = allocateTurnId(requestedTurnId);
      if (currentTurnId === null) return;

      try {
        const transcriptionPrompt = `Listen carefully to this user audio clip and transcribe ONLY what the user actually spoke.
Rules:
1. Never invent, guess, or hallucinate words that are not clearly spoken in the audio.
2. If the audio contains only background noise, static, breathing, coughs, clicks, or silence -> return {"silent": true, "unclear": false, "userTranscript": ""}
3. If the audio is an echo of NEC's own voice (last spoken message: "${lastSpokenModelReply}") -> return {"silent": true, "unclear": false, "userTranscript": ""}
4. If a person spoke, but the words are too mumbled, cut off, or unintelligible to be sure what they said -> return {"silent": false, "unclear": true, "userTranscript": ""}
5. Otherwise, return {"silent": false, "unclear": false, "userTranscript": "exact transcription of what the user said in English, Hinglish, or Hindi"}
Respond in strict JSON format only.`;

        const sttResponse = await generateWithFallback(
          ai,
          [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: 'audio/wav', data: base64Wav } },
                { text: transcriptionPrompt }
              ]
            }
          ],
          'You are an exact, zero-hallucination speech transcription engine for NEC.',
          false,
          'application/json'
        );

        if (!isTurnActive(currentTurnId)) return;

        const rawText = (sttResponse.text || '').trim();
        const cleanedJson = rawText
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
        let parsed: { silent?: boolean; unclear?: boolean; userTranscript?: string } = {};
        try {
          parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleanedJson);
        } catch {
          parsed = { silent: false, unclear: false, userTranscript: rawText };
        }

        // Fallback to dedicated gemini-3.5-transcribe if JSON transcript came back empty/ambiguous
        if (!parsed.silent && !parsed.unclear && !(parsed.userTranscript || '').trim()) {
          const transcribeClient = getAudioAIClient();
          if (transcribeClient) {
            try {
              const tRes = await transcribeClient.interactions.create({
                model: 'gemini-3.5-transcribe',
                input: [
                  { type: 'audio', data: base64Wav, mime_type: 'audio/wav' },
                  { type: 'text', text: 'Transcribe exactly what the user said. Return empty string if silence or noise.' }
                ],
                store: false
              } as any);
              const tText = String((tRes as any)?.output_text || '').trim();
              if (tText) {
                parsed = { silent: false, unclear: false, userTranscript: tText };
              }
            } catch {}
          }
        }

        if (parsed.silent) {
          if (clientWs.readyState === WebSocket.OPEN && currentTurnId === activeTurnId) {
            clientWs.send(JSON.stringify({ silentTurn: true, turnId: currentTurnId }));
          }
          return;
        }

        if (parsed.unclear) {
          await sendSpokenReply("Didn't catch that—say it again?", currentTurnId);
          return;
        }

        const transcriptText = (parsed.userTranscript || '').trim();
        if (!transcriptText) {
          if (clientWs.readyState === WebSocket.OPEN && currentTurnId === activeTurnId) {
            clientWs.send(JSON.stringify({ silentTurn: true, turnId: currentTurnId }));
          }
          return;
        }

        // Deduplicate against an identical turn that was just processed via SpeechRecognition
        const normTranscript = transcriptText.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
        const now = Date.now();
        if (!normTranscript || (normTranscript === lastUserPromptNorm && now - lastUserPromptTime < 1800)) {
          if (clientWs.readyState === WebSocket.OPEN && currentTurnId === activeTurnId) {
            clientWs.send(JSON.stringify({ silentTurn: true, turnId: currentTurnId }));
          }
          return;
        }
        lastUserPromptNorm = normTranscript;
        lastUserPromptTime = now;

        if (clientWs.readyState === WebSocket.OPEN && currentTurnId === activeTurnId) {
          clientWs.send(JSON.stringify({ userTranscript: transcriptText, turnId: currentTurnId }));
        }

        await processValidatedUserTurn(transcriptText, currentTurnId, clientLocalTime);
      } catch (err: any) {
        console.warn('[AudioTurn STT Notice]:', err?.message || err);
        if (isTurnActive(currentTurnId)) {
          await sendSpokenReply("Didn't quite catch that—say it one more time?", currentTurnId);
        }
      }
    };

    // Register message listener IMMEDIATELY so zero messages are ever lost on connection
    clientWs.on('message', async (data) => {
      try {
        const msg = JSON.parse(data.toString());
        
        // Handle WebSocket token authentication
        if (msg.type === 'auth') {
          const token = msg.token;
          if (!token || typeof token !== 'string') {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'AUTH_ERROR', error: 'Authentication token is required' }));
            }
            return;
          }
          if (!firebaseAdminApp) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'AUTH_ERROR', error: 'Firebase Admin not initialized on server' }));
            }
            return;
          }
          try {
            const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(token);
            authenticatedUid = decoded.uid;
            console.log(`[WebSocket] Client authenticated as UID: ${authenticatedUid}`);
            userMemoriesCache = await getUserMemories(authenticatedUid);
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({
                type: 'AUTH_SUCCESS',
                uid: authenticatedUid,
                memories: userMemoriesCache.map(m => m.content)
              }));
            }
          } catch (err: any) {
            console.warn('[WebSocket] Token verification failed:', err.message);
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({
                type: 'AUTH_ERROR',
                error: 'Invalid or expired Firebase token'
              }));
            }
          }
          return;
        }

        // Phase 4: Real-time bidirectional Gemini Live API streaming controls
        if (msg.type === 'START_LIVE_STREAM') {
          await startLiveStreamSession(msg.voiceName, msg.personalityMode);
          return;
        }
        if (msg.type === 'STOP_LIVE_STREAM') {
          closeLiveSession();
          return;
        }
        if (msg.type === 'LIVE_AUDIO_CHUNK' && typeof msg.audio === 'string' && msg.audio.length > 0) {
          if (liveSession && msg.audio.length <= 200000) {
            try {
              liveSession.sendRealtimeInput({
                audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' }
              });
            } catch (err: any) {
              console.warn('[LiveStream] Forward audio error:', err?.message || err);
            }
          } else if (!liveSession && !isOpeningLiveSession && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({
              type: 'LIVE_STREAM_UNAVAILABLE',
              reason: 'Live stream not active; falling back to standard voice mode.'
            }));
          }
          return;
        }

        // Handle user interruption (barge-in): cancel any in-flight reply immediately
        if (msg.type === 'INTERRUPT') {
          liveTurnCounter += 1;
          if (typeof msg.clientTurnId === 'number' && msg.clientTurnId > activeTurnId) {
            activeTurnId = msg.clientTurnId;
          } else {
            activeTurnId++;
          }
          isProcessingTurn = false;
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ interrupted: true, turnId: activeTurnId, liveTurnId: liveTurnCounter }));
          }
          return;
        }

        // Keepalive ping/pong for stable proxy connections
        if (msg.type === 'PING') {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'PONG' }));
          }
          return;
        }

        // Sync user memories from client (Firestore if authenticated; strictly per-socket memory otherwise)
        if (msg.type === 'SYNC_MEMORIES' && Array.isArray(msg.memories)) {
          if (authenticatedUid) {
            const existing = await getUserMemories(authenticatedUid);
            for (const mem of msg.memories) {
              if (typeof mem === 'string' && mem.trim() && !existing.some(em => em.content.toLowerCase() === mem.toLowerCase().trim())) {
                await saveUserMemory(authenticatedUid, { content: mem.trim(), category: 'general' });
              }
            }
            userMemoriesCache = await getUserMemories(authenticatedUid);
          } else {
            userMemoriesCache = msg.memories
              .filter((m: any): m is string => typeof m === 'string' && m.trim().length > 0)
              .slice(0, 40)
              .map((m: string, idx: number) => ({
                id: `local_${idx}`,
                content: m.trim(),
                category: 'general',
                timestamp: Date.now()
              }));
          }
          return;
        }

        // Update active personality mode / voice settings
        if (msg.type === 'SET_PERSONALITY' && typeof msg.mode === 'string') {
          userPersonalityMode = msg.mode;
          console.log(`[WebSocket] Personality mode updated to: ${userPersonalityMode}`);
          return;
        }
        if (msg.type === 'SET_SETTINGS') {
          let voiceChanged = false;
          if (typeof msg.personalityMode === 'string') {
            userPersonalityMode = msg.personalityMode;
          }
          if (typeof msg.voiceName === 'string') {
            const nextVoice = resolveTtsVoice(msg.voiceName);
            voiceChanged = nextVoice !== userVoiceName;
            userVoiceName = nextVoice;
          }
          if (voiceChanged && liveSession) {
            void startLiveStreamSession(userVoiceName, userPersonalityMode);
          }
          return;
        }
        if (typeof msg.voiceName === 'string') {
          userVoiceName = resolveTtsVoice(msg.voiceName);
        }
        if (typeof msg.personalityMode === 'string') {
          userPersonalityMode = msg.personalityMode;
        }

        // Dedicated startup prompt handler
        if (
          msg.clientContent?.turns?.[0]?.parts?.[0]?.text === "System initialized. Say your startup sequence." ||
          msg.textPrompt === "System initialized. Say your startup sequence."
        ) {
          await handleFastTurn("System initialized. Say your startup sequence.", msg.clientTime, msg.clientTurnId);
          return;
        }

        // Text prompt handling (super-fast turn)
        if (msg.textPrompt) {
          if (!checkWsTurnRate()) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ error: 'Too many voice requests per minute. Please slow down.' }));
            }
            return;
          }
          await handleFastTurn(String(msg.textPrompt).slice(0, 6000), msg.clientTime, msg.clientTurnId);
          return;
        }

        if (msg.clientContent?.turns?.[0]?.parts?.[0]?.text) {
          if (!checkWsTurnRate()) return;
          const userText = String(msg.clientContent.turns[0].parts[0].text).slice(0, 6000);
          await handleFastTurn(userText, msg.clientTime, msg.clientTurnId);
          return;
        }

        // Handle WAV audio turn fallback from client VAD
        if (msg.audioWav) {
          if (!checkWsTurnRate()) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ error: 'Too many voice requests per minute. Please pause briefly.' }));
            }
            return;
          }
          await handleAudioWavTurn(msg.audioWav, msg.clientTime, msg.clientTurnId);
          return;
        }

        // Handle tool responses from client (forward to Live session if active!)
        if (msg.toolResponse) {
          if (msg.toolResponse.functionResponses) {
            for (const fr of msg.toolResponse.functionResponses) {
              if (fr.name === 'saveMemory' && fr.response?.memory_saved && authenticatedUid) {
                const saved = String(fr.response.memory_saved).trim();
                const existing = await getUserMemories(authenticatedUid);
                if (!existing.some(m => m.content.toLowerCase() === saved.toLowerCase())) {
                  await saveUserMemory(authenticatedUid, {
                    content: saved,
                    category: 'general'
                  });
                  userMemoriesCache = await getUserMemories(authenticatedUid);
                }
              }
            }
            if (liveSession) {
              try {
                liveSession.sendToolResponse({
                  functionResponses: msg.toolResponse.functionResponses
                });
              } catch (err: any) {
                console.warn('[LiveStream] Tool response forward warning:', err?.message || err);
              }
            }
          }
          return;
        }
      } catch (e) {
        console.warn("[WebSocket] Notice processing client message:", e);
      }
    });

    clientWs.on('close', () => {
      isConnectionClosed = true;
      isProcessingTurn = false;
      activeTurnId += 100000;
      closeLiveSession();
      const remaining = Math.max(0, (wsConnectionsPerIp.get(clientIp) || 1) - 1);
      if (remaining === 0) wsConnectionsPerIp.delete(clientIp);
      else wsConnectionsPerIp.set(clientIp, remaining);
      conversationHistory.length = 0;
      sentVoiceTurnIds.clear();
      clientWs.removeAllListeners();
      console.log('[WebSocket] Client disconnected');
    });

    clientWs.on('error', (err) => {
      console.warn('[WebSocket] Socket error:', err);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use('/api/*', (req, res) => {
      res.status(404).json({ error: `API endpoint not found: ${req.originalUrl}` });
    });
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT} (Gemini configured: ${Boolean(resolveGeminiApiKey())})`);
  });
}

startServer();
