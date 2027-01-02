// Centralized API configuration for NEC AI
// Seamlessly supports:
// 1. Web Preview / Dev / Production (same-origin relative URLs or configured VITE_API_URL)
// 2. Android Capacitor Native (Render backend URL via VITE_API_URL or runtime override)

import { Capacitor } from '@capacitor/core';

// Default Render backend URL for mobile app deployment if VITE_API_URL is not set at build time
export const DEFAULT_RENDER_BACKEND_URL = 'https://zoya-ai-ka50.onrender.com';

const LEGACY_RETIRED_BACKEND_HOSTS = new Set(['zoya-ai.onrender.com']);
const STORAGE_KEY_API_BASE = 'zoya_custom_api_base_url';

export interface BackendHealthResult {
  ok: boolean;
  status: number;
  targetUrl: string;
  healthUrl: string;
  wsUrl: string;
  geminiConfigured: boolean;
  defaultVoice?: string;
  reason: string;
}

export interface ApiConfigDiagnostics {
  isNativeAndroid: boolean;
  isAiStudioPreview: boolean;
  customSavedUrl: string;
  viteEnvApiUrl: string;
  resolvedBaseUrl: string;
  healthEndpoint: string;
  liveWsUrl: string;
}

export function isAiStudioPreviewHost(): boolean {
  if (typeof window === 'undefined' || Capacitor.isNativePlatform()) return false;
  const host = window.location?.hostname || '';
  return host.endsWith('.run.app');
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '10.0.2.2' ||
    lower === '::1'
  );
}

export function normalizeApiBaseUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (!cleaned) return '';

  if (!/^https?:\/\//i.test(cleaned)) {
    const bareHost = cleaned.split('/')[0].split(':')[0];
    const scheme = isLocalHostname(bareHost) ? 'http://' : 'https://';
    cleaned = `${scheme}${cleaned}`;
  }

  try {
    const parsed = new URL(cleaned);
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return cleaned.replace(/\/+$/, '');
  }
}

export function getApiBaseUrl(): string {
  // In Google AI Studio hosted previews (*.run.app), always use the same-origin
  // AI Studio backend so a saved external URL cannot hijack preview voice/chat.
  if (isAiStudioPreviewHost()) {
    return '';
  }

  // 1. Check user-configured override in localStorage (useful in Android APK / self-hosting)
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(STORAGE_KEY_API_BASE);
    if (saved && saved.trim()) {
      const normalized = normalizeApiBaseUrl(saved);
      if (normalized) {
        try {
          const parsedHost = new URL(normalized).hostname.toLowerCase();
          if (LEGACY_RETIRED_BACKEND_HOSTS.has(parsedHost)) {
            console.info(`[ZoyaNet] Clearing retired backend URL (${normalized}); migrating to new default.`);
            localStorage.removeItem(STORAGE_KEY_API_BASE);
          } else {
            return normalized;
          }
        } catch {
          return normalized;
        }
      }
    }
  }

  // 2. Check Vite build-time environment variable
  const envUrl = (import.meta as any).env?.VITE_API_URL;
  if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
    const normalized = normalizeApiBaseUrl(envUrl);
    if (normalized) return normalized;
  }

  // 3. If running inside native Android / iOS Capacitor app without same-origin backend
  if (Capacitor.isNativePlatform()) {
    return DEFAULT_RENDER_BACKEND_URL;
  }

  // 4. Default for Web browser: use relative paths (empty string) for same-origin dev & prod
  return '';
}

export function setApiBaseUrl(url: string | null): void {
  if (typeof window === 'undefined') return;
  const normalized = normalizeApiBaseUrl(url);
  if (!normalized) {
    localStorage.removeItem(STORAGE_KEY_API_BASE);
  } else {
    localStorage.setItem(STORAGE_KEY_API_BASE, normalized);
  }
  console.info('[ZoyaNet] Custom API base URL updated:', getApiConfigDiagnostics());
}

export function getApiEndpoint(path: string, overrideBaseUrl?: string | null): string {
  const base =
    overrideBaseUrl !== undefined
      ? normalizeApiBaseUrl(overrideBaseUrl)
      : getApiBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function getLiveWebSocketUrl(overrideBaseUrl?: string | null): string {
  const base =
    overrideBaseUrl !== undefined
      ? normalizeApiBaseUrl(overrideBaseUrl)
      : getApiBaseUrl();
  if (base) {
    try {
      const parsed = new URL(base);
      const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProtocol}//${parsed.host}/live`;
    } catch {
      // Fallback below
    }
  }

  // Web fallback using current window.location
  if (typeof window !== 'undefined' && window.location) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/live`;
  }

  return 'wss://zoya-ai-ka50.onrender.com/live';
}

export function getApiConfigDiagnostics(): ApiConfigDiagnostics {
  const customSavedUrl =
    typeof window !== 'undefined' ? (localStorage.getItem(STORAGE_KEY_API_BASE) || '') : '';
  const viteEnvApiUrl = String((import.meta as any).env?.VITE_API_URL || '');
  const resolvedBaseUrl = getApiBaseUrl();
  return {
    isNativeAndroid: Capacitor.isNativePlatform(),
    isAiStudioPreview: isAiStudioPreviewHost(),
    customSavedUrl,
    viteEnvApiUrl,
    resolvedBaseUrl,
    healthEndpoint: getApiEndpoint('/api/health'),
    liveWsUrl: getLiveWebSocketUrl()
  };
}

export async function probeBackendHealth(
  overrideBaseUrl?: string | null,
  timeoutMs = 6000
): Promise<BackendHealthResult> {
  const targetBase =
    overrideBaseUrl !== undefined ? normalizeApiBaseUrl(overrideBaseUrl) : getApiBaseUrl();
  const healthUrl = getApiEndpoint('/api/health', targetBase || undefined);
  const wsUrl = getLiveWebSocketUrl(targetBase || undefined);
  const displayTarget = targetBase || (typeof window !== 'undefined' ? window.location.origin : 'same-origin');

  if (Capacitor.isNativePlatform() && targetBase) {
    try {
      const parsed = new URL(targetBase);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        const reason = `Configured Server URL (${targetBase}) points to localhost, which is unreachable inside an Android APK. Set your live HTTPS backend URL in Settings.`;
        console.error('[ZoyaNet] Health probe blocked:', reason);
        return {
          ok: false,
          status: 0,
          targetUrl: displayTarget,
          healthUrl,
          wsUrl,
          geminiConfigured: false,
          reason
        };
      }
    } catch {
      // Ignore malformed URL check here; fetch below will report it cleanly
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    console.info('[ZoyaNet] Probing backend health:', { healthUrl, wsUrl });
    const res = await fetch(healthUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal
    });
    const rawBody = await res.text();
    const renderRouting = res.headers.get('x-render-routing') || '';

    if (res.status === 503 && (renderRouting.includes('suspend') || /service suspended/i.test(rawBody))) {
      const reason = `Backend (${displayTarget}) is suspended on Render (HTTP 503). Resume or redeploy your backend service, or set a live Server URL in Settings.`;
      console.error('[ZoyaNet] Health probe failed:', { status: 503, renderRouting, healthUrl });
      return {
        ok: false,
        status: 503,
        targetUrl: displayTarget,
        healthUrl,
        wsUrl,
        geminiConfigured: false,
        reason
      };
    }

    if (!res.ok) {
      const reason =
        res.status >= 500
          ? `Backend (${displayTarget}) returned HTTP ${res.status}. The server may be starting up or encountering an error.`
          : `Backend (${displayTarget}) returned HTTP ${res.status}. Verify the Server URL in Settings.`;
      console.error('[ZoyaNet] Health probe HTTP error:', { status: res.status, healthUrl, snippet: rawBody.slice(0, 160) });
      return {
        ok: false,
        status: res.status,
        targetUrl: displayTarget,
        healthUrl,
        wsUrl,
        geminiConfigured: false,
        reason
      };
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      const reason = `Backend (${displayTarget}) returned non-JSON HTML instead of API data. Ensure the URL points to the NEC Node backend (not a login wall or static page).`;
      console.error('[ZoyaNet] Health probe non-JSON response:', { healthUrl, snippet: rawBody.slice(0, 160) });
      return {
        ok: false,
        status: res.status,
        targetUrl: displayTarget,
        healthUrl,
        wsUrl,
        geminiConfigured: false,
        reason
      };
    }

    if (parsed?.status !== 'ok') {
      const reason = `Backend (${displayTarget}) responded unexpectedly without status=ok.`;
      return {
        ok: false,
        status: res.status,
        targetUrl: displayTarget,
        healthUrl,
        wsUrl,
        geminiConfigured: false,
        reason
      };
    }

    const geminiConfigured = Boolean(parsed.geminiConfigured);
    const reason = geminiConfigured
      ? `Connected to ${displayTarget} (Gemini ready)`
      : `Connected to ${displayTarget}, but GEMINI_API_KEY is missing on the server`;

    console.info('[ZoyaNet] Health probe succeeded:', { healthUrl, geminiConfigured, defaultVoice: parsed.defaultVoice });
    return {
      ok: true,
      status: res.status,
      targetUrl: displayTarget,
      healthUrl,
      wsUrl,
      geminiConfigured,
      defaultVoice: parsed.defaultVoice,
      reason
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const reason = offline
      ? 'No internet connection detected on this device.'
      : isTimeout
      ? `Connection to ${displayTarget} timed out after ${Math.round(timeoutMs / 1000)}s.`
      : `Unable to reach ${displayTarget} (${err?.message || 'network or CORS failure'}). Check internet access, Render service status, or Server URL in Settings.`;
    console.error('[ZoyaNet] Health probe network error:', { healthUrl, error: err?.message || err });
    return {
      ok: false,
      status: 0,
      targetUrl: displayTarget,
      healthUrl,
      wsUrl,
      geminiConfigured: false,
      reason
    };
  } finally {
    clearTimeout(timer);
  }
}

