import { ZoyaNativeBridge, isNativeAndroid } from './ZoyaNativeBridge';

export interface TaskStep {
  id: string;
  label: string;
  run: () => Promise<{ success: boolean; message?: string; error?: string; requiresConfirmation?: boolean }>;
  verifyScreenChange?: boolean;
  maxRetries?: number;
}

export interface TaskRunResult {
  success: boolean;
  cancelled: boolean;
  requiresConfirmation?: boolean;
  completedSteps: number;
  totalSteps: number;
  message: string;
  stepsLog: Array<{ label: string; ok: boolean; detail: string }>;
}

async function readScreenHash(): Promise<string> {
  if (!isNativeAndroid()) return '';
  try {
    const res = await ZoyaNativeBridge.dispatchFunction({ name: 'readScreenSnapshot', args: {} });
    return String(res?.result?.snapshot?.screenHash || '');
  } catch {
    return '';
  }
}

function pushHudProgress(
  stateName: 'executing' | 'done' | 'failed',
  subtitle: string,
  body: string,
  progress: number
) {
  if (!isNativeAndroid()) return;
  ZoyaNativeBridge.updateHUDState({
    listening: false,
    speaking: false,
    processing: stateName === 'executing',
    stateName,
    statusText: stateName === 'executing' ? 'Executing' : stateName === 'done' ? 'Done' : 'Failed',
    subtitle,
    body,
    progress,
  }).catch(() => {});
}

class TaskPlannerService {
  private activeAbortController: AbortController | null = null;

  public isRunning(): boolean {
    return this.activeAbortController !== null;
  }

  public cancelActiveTask(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
      pushHudProgress('failed', 'Cancelled', 'Task cancelled by user.', 0);
    }
  }

  /**
   * Executes a multi-step device plan sequentially with:
   * - optional screenHash verification on Android
   * - bounded retry (default max 1 retry per step)
   * - stop-on-confirmation-required safety gate
   * - cancellation support
   * - live progress updates to the Dynamic Island HUD
   */
  public async runPlan(
    planTitle: string,
    steps: TaskStep[],
    onProgress?: (info: { current: number; total: number; label: string; progress: number }) => void
  ): Promise<TaskRunResult> {
    if (steps.length === 0) {
      return {
        success: false,
        cancelled: false,
        completedSteps: 0,
        totalSteps: 0,
        message: 'No steps to execute.',
        stepsLog: [],
      };
    }

    // Cancel any overlapping run cleanly
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    const controller = new AbortController();
    this.activeAbortController = controller;

    const stepsLog: Array<{ label: string; ok: boolean; detail: string }> = [];
    let completed = 0;

    try {
      for (let i = 0; i < steps.length; i++) {
        if (controller.signal.aborted) {
          return {
            success: false,
            cancelled: true,
            completedSteps: completed,
            totalSteps: steps.length,
            message: 'Task cancelled.',
            stepsLog,
          };
        }

        const step = steps[i];
        const maxRetries = Math.min(Math.max(step.maxRetries ?? 1, 0), 2);
        const progress = Math.round(((i + 0.15) / steps.length) * 100);
        const subtitle = `Step ${i + 1} of ${steps.length} · ${planTitle}`;

        onProgress?.({ current: i + 1, total: steps.length, label: step.label, progress });
        pushHudProgress('executing', subtitle, step.label, progress);

        let beforeHash = '';
        if (step.verifyScreenChange && isNativeAndroid()) {
          beforeHash = await readScreenHash();
        }

        let lastRes: { success: boolean; message?: string; error?: string; requiresConfirmation?: boolean } = {
          success: false,
          message: 'Step did not run.',
        };

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (controller.signal.aborted) break;
          lastRes = await step.run();
          if (lastRes.requiresConfirmation) {
            const msg = lastRes.message || lastRes.error || 'Confirmation required before continuing.';
            stepsLog.push({ label: step.label, ok: false, detail: msg });
            pushHudProgress('failed', 'Confirmation Needed', msg, Math.round((completed / steps.length) * 100));
            return {
              success: false,
              cancelled: false,
              requiresConfirmation: true,
              completedSteps: completed,
              totalSteps: steps.length,
              message: msg,
              stepsLog,
            };
          }
          if (lastRes.success) {
            if (step.verifyScreenChange && isNativeAndroid() && beforeHash) {
              await new Promise((r) => setTimeout(r, 320));
              const afterHash = await readScreenHash();
              if (afterHash && afterHash === beforeHash && attempt < maxRetries) {
                continue;
              }
            }
            break;
          }
          if (attempt < maxRetries) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }

        if (!lastRes.success) {
          const detail = lastRes.error || lastRes.message || `${step.label} failed`;
          stepsLog.push({ label: step.label, ok: false, detail });
          pushHudProgress('failed', subtitle, detail, Math.round((completed / steps.length) * 100));
          return {
            success: false,
            cancelled: false,
            completedSteps: completed,
            totalSteps: steps.length,
            message: detail,
            stepsLog,
          };
        }

        completed += 1;
        const donePct = Math.round((completed / steps.length) * 100);
        stepsLog.push({ label: step.label, ok: true, detail: lastRes.message || 'Done' });
        pushHudProgress(
          completed === steps.length ? 'done' : 'executing',
          completed === steps.length ? 'Task Complete' : subtitle,
          lastRes.message || step.label,
          donePct
        );
      }

      return {
        success: true,
        cancelled: false,
        completedSteps: completed,
        totalSteps: steps.length,
        message: `${planTitle} completed (${completed}/${steps.length}).`,
        stepsLog,
      };
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }
}

export const taskPlannerService = new TaskPlannerService();
