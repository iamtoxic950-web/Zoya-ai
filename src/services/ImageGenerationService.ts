import { getApiEndpoint } from '../config/api';
import { getLocalDeviceId } from './LocalDeviceStorage';

export type ImageGenerationErrorType = 'QUOTA_EXHAUSTED' | 'PAID_REQUIRED' | 'NETWORK_ERROR' | 'UNKNOWN';

export interface ImageGenerationError {
  type: ImageGenerationErrorType;
  message: string;
  canRetry: boolean;
  retryAfterSeconds?: number;
}

export interface GeneratedImageMetadata {
  id: string;
  uid: string;
  prompt: string;
  aspectRatio: string;
  createdAt: number;
  provider: string;
  localImageDataUrl?: string;
}

export interface ImageGenOptions {
  aspectRatio?: string;
  signal?: AbortSignal;
}

export interface GeneratedImageResult {
  imageUrl: string;
  caption?: string;
  metadata: GeneratedImageMetadata;
}

const IMAGE_HISTORY_KEY = 'zoya_image_history_v1';

class ImageGenerationService {
  private lastRequestTime = 0;
  private readonly MIN_REQUEST_INTERVAL_MS = 3000;

  public async generateImage(
    prompt: string,
    aspectRatio = '1:1',
    options?: ImageGenOptions
  ): Promise<GeneratedImageResult> {
    const trimmed = prompt.trim();
    if (!trimmed) {
      throw {
        type: 'UNKNOWN',
        message: 'Prompt cannot be empty.',
        canRetry: false
      } as ImageGenerationError;
    }

    const now = Date.now();
    if (now - this.lastRequestTime < this.MIN_REQUEST_INTERVAL_MS) {
      const waitSeconds = Math.ceil(
        (this.MIN_REQUEST_INTERVAL_MS - (now - this.lastRequestTime)) / 1000
      );
      throw {
        type: 'QUOTA_EXHAUSTED',
        message: `Please wait ${waitSeconds}s before generating another image.`,
        canRetry: true,
        retryAfterSeconds: waitSeconds
      } as ImageGenerationError;
    }
    this.lastRequestTime = now;

    const endpoint = getApiEndpoint('/api/generate-image');
    const deviceId = getLocalDeviceId();

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Zoya-Device-Id': deviceId
        },
        body: JSON.stringify({
          prompt: trimmed,
          aspectRatio
        }),
        signal: options?.signal
      });
    } catch {
      throw {
        type: 'NETWORK_ERROR',
        message: 'Network error. Please check your connection and try again.',
        canRetry: true
      } as ImageGenerationError;
    }

    const data = await response.json().catch(() => ({}));
    const hasError = !response.ok || data.success === false || Boolean(data.error && !data.imageUrl);

    if (hasError) {
      const errText = (data.error || '').toLowerCase();
      const isPaidRequired =
        data.requiresPaidKey ||
        errText.includes('limit: 0') ||
        errText.includes('freetier') ||
        errText.includes('billing') ||
        errText.includes('paid');
      const isQuota =
        data.isQuota ||
        response.status === 429 ||
        errText.includes('quota') ||
        errText.includes('resource_exhausted');

      if (isPaidRequired) {
        throw {
          type: 'PAID_REQUIRED',
          message:
            'Image generation is unavailable on this free backend key because it requires billing. Voice, chat, memory, and reminders remain active.',
          canRetry: false
        } as ImageGenerationError;
      }

      if (isQuota) {
        throw {
          type: 'QUOTA_EXHAUSTED',
          message: 'Image rate limit reached. Please wait a moment and try again.',
          canRetry: true,
          retryAfterSeconds: 30
        } as ImageGenerationError;
      }

      throw {
        type: 'UNKNOWN',
        message: data.error || `Server error (${response.status}). Please try again.`,
        canRetry: true
      } as ImageGenerationError;
    }

    if (!data.imageUrl) {
      throw {
        type: 'UNKNOWN',
        message: 'No image returned. Please refine your prompt and try again.',
        canRetry: true
      } as ImageGenerationError;
    }

    const imageId = `img_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const metadata: GeneratedImageMetadata = {
      id: imageId,
      uid: deviceId,
      prompt: trimmed,
      aspectRatio,
      createdAt: Date.now(),
      provider: 'gemini-3.1-flash-image',
      localImageDataUrl: data.imageUrl
    };

    // Save lightweight metadata locally on this device only
    try {
      const prev = await this.getUserImageHistory();
      const lightweight = {
        id: metadata.id,
        uid: metadata.uid,
        prompt: metadata.prompt,
        aspectRatio: metadata.aspectRatio,
        createdAt: metadata.createdAt,
        provider: metadata.provider
      };
      localStorage.setItem(IMAGE_HISTORY_KEY, JSON.stringify([lightweight, ...prev].slice(0, 30)));
    } catch {}

    return {
      imageUrl: data.imageUrl,
      caption: data.caption,
      metadata
    };
  }

  public async getUserImageHistory(): Promise<GeneratedImageMetadata[]> {
    try {
      const raw = localStorage.getItem(IMAGE_HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as GeneratedImageMetadata[];
      }
    } catch {}
    return [];
  }
}

export const imageGenerationService = new ImageGenerationService();
