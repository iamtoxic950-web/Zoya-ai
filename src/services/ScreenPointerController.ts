import { NavigationTab } from '../types';
import { isNativeAndroid, ZoyaNativeBridge } from './ZoyaNativeBridge';

export type PointerActionKind =
  | 'idle'
  | 'moving'
  | 'tap'
  | 'double_tap'
  | 'long_press'
  | 'swipe'
  | 'type'
  | 'media'
  | 'nav'
  | 'open';

export interface ScreenPointerState {
  visible: boolean;
  x: number;
  y: number;
  fromX?: number;
  fromY?: number;
  actionKind: PointerActionKind;
  label: string;
  rippleKey: number;
}

export interface ScreenActionArgs {
  action?: string;
  targetText?: string;
  text?: string;
  direction?: string;
  xPercent?: number;
  yPercent?: number;
  submit?: boolean;
  confirmed?: boolean;
}

type PointerListener = (state: ScreenPointerState) => void;

interface AppNavigationHooks {
  navigateTab?: (tab: NavigationTab) => void;
  openMenu?: () => void;
  closeMenu?: () => void;
  getActiveTab?: () => NavigationTab;
}

const DEFAULT_STATE: ScreenPointerState = {
  visible: false,
  x: typeof window !== 'undefined' ? window.innerWidth * 0.5 : 200,
  y: typeof window !== 'undefined' ? window.innerHeight * 0.5 : 350,
  actionKind: 'idle',
  label: '',
  rippleKey: 0,
};

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function getViewportSize() {
  if (typeof window === 'undefined') {
    return { w: 400, h: 800 };
  }
  return {
    w: Math.max(window.innerWidth || 400, 320),
    h: Math.max(window.innerHeight || 800, 480),
  };
}

function isElementVisible(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 4 && rect.height > 4 && rect.bottom > 0 && rect.right > 0;
}

function setReactInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

class ScreenPointerController {
  private state: ScreenPointerState = { ...DEFAULT_STATE };
  private listeners: Set<PointerListener> = new Set();
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private navHooks: AppNavigationHooks = {};

  public subscribe(listener: PointerListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => {
      this.listeners.delete(listener);
    };
  }

  public registerAppHooks(hooks: AppNavigationHooks) {
    this.navHooks = { ...this.navHooks, ...hooks };
  }

  private emit(partial: Partial<ScreenPointerState>) {
    this.state = { ...this.state, ...partial };
    const snapshot = { ...this.state };
    this.listeners.forEach((l) => l(snapshot));
  }

  private scheduleAutoHide(delayMs = 2400) {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.emit({
        visible: false,
        actionKind: 'idle',
        label: '',
        fromX: undefined,
        fromY: undefined,
      });
    }, delayMs);
  }

  public hide() {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    this.emit({
      visible: false,
      actionKind: 'idle',
      label: '',
      fromX: undefined,
      fromY: undefined,
    });
    if (isNativeAndroid()) {
      ZoyaNativeBridge.dispatchFunction({
        name: 'performScreenAction',
        args: { action: 'hide_pointer' },
      }).catch(() => {});
    }
  }

  public async showAppLaunchHint(label: string) {
    const { w, h } = getViewportSize();
    this.emit({
      visible: true,
      x: Math.round(w * 0.5),
      y: Math.round(h * 0.48),
      actionKind: 'open',
      label: label.slice(0, 22),
      rippleKey: this.state.rippleKey + 1,
    });
    this.scheduleAutoHide(2200);
  }

  private findElementByLabel(targetText: string, preferInputs = false): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const norm = targetText.trim().toLowerCase();
    if (!norm) return null;

    const selector = preferInputs
      ? 'input:not([disabled]), textarea:not([disabled]), [contenteditable="true"]'
      : 'button:not([disabled]), a, [role="button"], input:not([disabled]), textarea:not([disabled]), [aria-label]';

    const candidates = Array.from(document.querySelectorAll(selector)).filter(isElementVisible);
    let bestEl: HTMLElement | null = null;
    let bestScore = 0;

    for (const el of candidates) {
      const text = (el.innerText || el.textContent || '').trim().toLowerCase();
      const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
      const title = (el.getAttribute('title') || '').trim().toLowerCase();
      const placeholder = (el.getAttribute('placeholder') || '').trim().toLowerCase();

      const haystacks = [text, aria, title, placeholder].filter(Boolean);
      for (const h of haystacks) {
        let score = 0;
        if (h === norm) score = 100;
        else if (h.startsWith(norm)) score = 80;
        else if (h.includes(norm)) score = 60;
        else if (norm.includes(h) && h.length >= 3) score = 45;

        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      }
    }

    return bestEl;
  }

  private findBestInputElement(targetText?: string): HTMLInputElement | HTMLTextAreaElement | null {
    if (typeof document === 'undefined') return null;
    if (targetText) {
      const matched = this.findElementByLabel(targetText, true);
      if (matched instanceof HTMLInputElement || matched instanceof HTMLTextAreaElement) {
        return matched;
      }
    }
    const active = document.activeElement;
    if (
      (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
      isElementVisible(active)
    ) {
      return active;
    }
    const inputs = Array.from(
      document.querySelectorAll('input:not([disabled]):not([type="hidden"]):not([type="file"]), textarea:not([disabled])')
    ).filter(isElementVisible);

    if (inputs.length > 0) {
      return inputs[inputs.length - 1] as HTMLInputElement | HTMLTextAreaElement;
    }
    return null;
  }

  private matchInternalTab(targetText: string): NavigationTab | 'menu' | null {
    const t = targetText.trim().toLowerCase();
    if (!t) return null;
    if (t === 'menu' || t.includes('drawer') || t.includes('sidebar')) return 'menu';
    if (t === 'voice' || t === 'home' || t.includes('voice core')) return 'home';
    if (t.includes('chat')) return 'chat';
    if (t.includes('history')) return 'history';
    if (t.includes('memory') || t.includes('memories')) return 'memory';
    if (t.includes('reminder')) return 'reminders';
    if (t.includes('setting') || t.includes('config')) return 'settings';
    return null;
  }

  private findScrollableTarget(x: number, y: number): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const atPoint = document.elementFromPoint(x, y);
    let node: HTMLElement | null = atPoint instanceof HTMLElement ? atPoint : null;
    while (node && node !== document.body) {
      const style = window.getComputedStyle(node);
      const canScrollY =
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        node.scrollHeight > node.clientHeight + 4;
      const canScrollX =
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        node.scrollWidth > node.clientWidth + 4;
      if (canScrollY || canScrollX) return node;
      node = node.parentElement;
    }
    const fallbacks = Array.from(document.querySelectorAll('main, .overflow-y-auto')).filter(isElementVisible);
    return (
      fallbacks.find((el) => el.scrollHeight > el.clientHeight + 4) ||
      fallbacks[0] ||
      null
    );
  }

  public async executeAction(
    rawArgs: ScreenActionArgs
  ): Promise<{ success: boolean; message: string; requiresConfirmation?: boolean }> {
    const action = String(rawArgs?.action || 'tap').trim().toLowerCase();
    const targetText = rawArgs?.targetText ? String(rawArgs.targetText).trim() : '';
    const textToType = rawArgs?.text !== undefined ? String(rawArgs.text) : '';
    const direction = String(rawArgs?.direction || 'down').trim().toLowerCase();
    const submit = Boolean(rawArgs?.submit);
    const confirmed = Boolean(rawArgs?.confirmed);
    const { w, h } = getViewportSize();

    if (action === 'hide_pointer' || action === 'hide') {
      this.hide();
      return { success: true, message: 'Screen pointer hidden' };
    }

    // Determine coordinate if percentage is explicitly supplied
    const hasPct = typeof rawArgs?.xPercent === 'number' && typeof rawArgs?.yPercent === 'number';
    let targetX = hasPct ? Math.round((Math.max(2, Math.min(98, rawArgs.xPercent!)) / 100) * w) : Math.round(w * 0.5);
    let targetY = hasPct ? Math.round((Math.max(2, Math.min(98, rawArgs.yPercent!)) / 100) * h) : Math.round(h * 0.5);

    // 1. Always also invoke native Android Accessibility + System Overlay cursor when running inside APK
    let nativeResult: any = null;
    const nativePromise = isNativeAndroid()
      ? ZoyaNativeBridge.dispatchFunction({
          name: 'performScreenAction',
          args: {
            action,
            targetText,
            text: textToType,
            direction,
            xPercent: rawArgs?.xPercent ?? -1,
            yPercent: rawArgs?.yPercent ?? -1,
            submit,
            confirmed,
          },
        }).catch(() => null)
      : Promise.resolve(null);

    // 2. Execute responsive Web/In-App pointer visual + real DOM action
    if (action === 'tap' || action === 'double_tap' || action === 'long_press' || action === 'open' || action === 'click') {
      const matchedEl = targetText ? this.findElementByLabel(targetText) : null;
      if (matchedEl) {
        const rect = matchedEl.getBoundingClientRect();
        targetX = Math.round(rect.left + rect.width / 2);
        targetY = Math.round(rect.top + rect.height / 2);
      }

      this.emit({
        visible: true,
        x: targetX,
        y: targetY,
        fromX: undefined,
        fromY: undefined,
        actionKind: 'moving',
        label: targetText ? `Tap ${targetText.slice(0, 14)}` : 'Tap',
      });

      await sleep(230);

      this.emit({
        visible: true,
        x: targetX,
        y: targetY,
        actionKind: action === 'long_press' ? 'long_press' : action === 'double_tap' ? 'double_tap' : 'tap',
        label: targetText ? targetText.slice(0, 18) : 'Tap',
        rippleKey: this.state.rippleKey + 1,
      });

      if (matchedEl) {
        matchedEl.focus?.();
        matchedEl.click();
        if (action === 'double_tap') {
          await sleep(110);
          matchedEl.click();
        }
        this.scheduleAutoHide(2100);
        nativeResult = await nativePromise;
        return { success: true, message: `Tapped ${targetText || 'target'}` };
      }

      const internalTab = targetText ? this.matchInternalTab(targetText) : null;
      if (internalTab === 'menu' && this.navHooks.openMenu) {
        this.navHooks.openMenu();
        this.scheduleAutoHide(2000);
        nativeResult = await nativePromise;
        return { success: true, message: 'Opened menu' };
      }
      if (internalTab && internalTab !== 'menu' && this.navHooks.navigateTab) {
        this.navHooks.navigateTab(internalTab);
        this.scheduleAutoHide(2000);
        nativeResult = await nativePromise;
        return { success: true, message: `Opened ${internalTab}` };
      }

      if (hasPct && typeof document !== 'undefined') {
        const elAtPoint = document.elementFromPoint(targetX, targetY);
        if (elAtPoint instanceof HTMLElement) {
          elAtPoint.focus?.();
          elAtPoint.click();
        }
      }

      nativeResult = await nativePromise;
      this.scheduleAutoHide(2100);
      if (isNativeAndroid()) {
        const msg = String(nativeResult?.result?.message || `Could not find target '${targetText || 'on screen'}'.`);
        const reqConfirm = Boolean(nativeResult?.result?.requiresConfirmation) || msg.startsWith('CONFIRMATION_REQUIRED:');
        return {
          success: reqConfirm ? false : nativeResult?.result?.success === true,
          message: msg,
          requiresConfirmation: reqConfirm || undefined,
        };
      }
      return {
        success: false,
        message: `Could not find '${targetText || 'target'}' on screen.`,
      };
    }

    if (action === 'swipe' || action === 'scroll') {
      const startX = hasPct ? targetX : Math.round(w * 0.5);
      const startY = hasPct ? targetY : Math.round(h * 0.55);
      let endX = startX;
      let endY = startY;
      const dx = Math.round(w * 0.32);
      const dy = Math.round(h * 0.28);

      if (direction === 'down') {
        endY = Math.max(80, startY - dy);
      } else if (direction === 'up') {
        endY = Math.min(h - 80, startY + dy);
      } else if (direction === 'left') {
        endX = Math.max(40, startX - dx);
      } else if (direction === 'right') {
        endX = Math.min(w - 40, startX + dx);
      }

      this.emit({
        visible: true,
        x: startX,
        y: startY,
        fromX: undefined,
        fromY: undefined,
        actionKind: 'moving',
        label: `Swipe ${direction}`,
      });

      await sleep(140);

      this.emit({
        visible: true,
        fromX: startX,
        fromY: startY,
        x: endX,
        y: endY,
        actionKind: 'swipe',
        label: `Swipe ${direction}`,
        rippleKey: this.state.rippleKey + 1,
      });

      const scrollEl = this.findScrollableTarget(startX, startY);
      const scrollAmountY = direction === 'down' ? 380 : direction === 'up' ? -380 : 0;
      const scrollAmountX = direction === 'left' ? 280 : direction === 'right' ? -280 : 0;
      if (scrollEl) {
        scrollEl.scrollBy({ top: scrollAmountY, left: scrollAmountX, behavior: 'smooth' });
      } else if (typeof window !== 'undefined') {
        window.scrollBy({ top: scrollAmountY, left: scrollAmountX, behavior: 'smooth' });
      }

      nativeResult = await nativePromise;
      this.scheduleAutoHide(2100);
      if (isNativeAndroid()) {
        return {
          success: nativeResult?.result?.success === true,
          message: nativeResult?.result?.message || `Swipe ${direction} failed`,
        };
      }
      return {
        success: Boolean(scrollEl),
        message: scrollEl ? `Scrolled ${direction}` : `No scrollable view found for ${direction}`,
      };
    }

    if (action === 'type') {
      const inputEl = this.findBestInputElement(targetText || undefined);
      if (inputEl) {
        const rect = inputEl.getBoundingClientRect();
        targetX = Math.round(rect.left + Math.min(rect.width * 0.4, 120));
        targetY = Math.round(rect.top + rect.height / 2);
      }

      this.emit({
        visible: true,
        x: targetX,
        y: targetY,
        fromX: undefined,
        fromY: undefined,
        actionKind: 'moving',
        label: 'Focus input',
      });

      await sleep(220);

      this.emit({
        visible: true,
        x: targetX,
        y: targetY,
        actionKind: 'type',
        label: textToType ? `Type "${textToType.slice(0, 14)}"` : 'Typing',
        rippleKey: this.state.rippleKey + 1,
      });

      if (inputEl) {
        inputEl.focus();
        inputEl.click();
        setReactInputValue(inputEl, textToType);
        if (submit) {
          await sleep(160);
          const form = inputEl.closest('form');
          const submitBtn = form?.querySelector('button[type="submit"]:not([disabled])') as HTMLButtonElement | null;
          if (submitBtn) {
            const btnRect = submitBtn.getBoundingClientRect();
            this.emit({
              visible: true,
              x: Math.round(btnRect.left + btnRect.width / 2),
              y: Math.round(btnRect.top + btnRect.height / 2),
              actionKind: 'tap',
              label: 'Send',
              rippleKey: this.state.rippleKey + 1,
            });
            submitBtn.click();
          } else {
            form?.requestSubmit?.();
          }
        }
      }

      nativeResult = await nativePromise;
      this.scheduleAutoHide(2400);
      const nativeMsg = String(nativeResult?.result?.message || '');
      const reqConfirm = Boolean(nativeResult?.result?.requiresConfirmation) || nativeMsg.startsWith('CONFIRMATION_REQUIRED:');
      if (reqConfirm) {
        return {
          success: false,
          message: nativeMsg || 'Confirmation required before submitting.',
          requiresConfirmation: true,
        };
      }
      return {
        success: Boolean(inputEl || nativeResult?.result?.success),
        message: inputEl ? `Typed "${textToType}"` : nativeMsg || 'Dispatched text input',
      };
    }

    if (action === 'play' || action === 'pause' || action === 'next' || action === 'previous') {
      this.emit({
        visible: true,
        x: Math.round(w * 0.5),
        y: Math.round(h * 0.5),
        fromX: undefined,
        fromY: undefined,
        actionKind: 'media',
        label: action.charAt(0).toUpperCase() + action.slice(1),
        rippleKey: this.state.rippleKey + 1,
      });

      if (typeof document !== 'undefined') {
        const mediaEls = Array.from(document.querySelectorAll('audio, video')) as HTMLMediaElement[];
        for (const media of mediaEls) {
          if (action === 'pause') media.pause();
          else if (action === 'play') media.play().catch(() => {});
        }
      }

      nativeResult = await nativePromise;
      this.scheduleAutoHide(2100);
      if (isNativeAndroid()) {
        return {
          success: nativeResult?.result?.success === true,
          message: nativeResult?.result?.message || `Media ${action} failed`,
        };
      }
      const hadMedia = typeof document !== 'undefined' && document.querySelectorAll('audio, video').length > 0;
      return {
        success: hadMedia,
        message: hadMedia ? `Media ${action} executed` : `No active media found to ${action}`,
      };
    }

    if (action === 'back' || action === 'home' || action === 'recents' || action === 'notifications' || action === 'close') {
      const navX = action === 'back' ? Math.round(w * 0.22) : Math.round(w * 0.5);
      const navY = action === 'notifications' ? Math.round(h * 0.12) : Math.round(h * 0.88);
      this.emit({
        visible: true,
        x: navX,
        y: navY,
        fromX: undefined,
        fromY: undefined,
        actionKind: 'nav',
        label: action.charAt(0).toUpperCase() + action.slice(1),
        rippleKey: this.state.rippleKey + 1,
      });

      if (!isNativeAndroid()) {
        if ((action === 'back' || action === 'home') && this.navHooks.navigateTab) {
          this.navHooks.closeMenu?.();
          this.navHooks.navigateTab('home');
        } else if (action === 'close') {
          this.navHooks.closeMenu?.();
        }
      }

      nativeResult = await nativePromise;
      this.scheduleAutoHide(2000);
      if (isNativeAndroid()) {
        return {
          success: nativeResult?.result?.success === true,
          message: nativeResult?.result?.message || `Failed to execute ${action}`,
        };
      }
      const webHandled = action === 'back' || action === 'home' || action === 'close';
      return {
        success: webHandled,
        message: webHandled ? `Executed ${action}` : `${action} requires Android Accessibility Service.`,
      };
    }

    nativeResult = await nativePromise;
    this.scheduleAutoHide(2000);
    return {
      success: nativeResult?.result?.success === true,
      message: nativeResult?.result?.message || `Action '${action}' is not supported.`,
    };
  }
}

export const screenPointerController = new ScreenPointerController();
