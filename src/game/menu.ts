/**
 * Main menu.
 *
 * The pure phase machine (`MenuController`) is deliberately DOM-free so the
 * lifecycle can be validated in tests. The DOM-facing `Menu` binds it to the
 * static overlay in index.html: it shows the arcade title, wires the start
 * button and the Enter/Space keys, and hides itself once the race begins.
 */

export const MENU_TITLE = 'InkKart';
export const MENU_START_LABEL = 'START';
export const MENU_START_KEYS = ['Enter', 'Space'] as const;
export type MenuPhase = 'menu' | 'racing';

export interface MenuKeyEvent {
  code?: string;
  preventDefault?: () => void;
}

/** Whether a key code starts the race. */
export function isStartKey(code: string | undefined): boolean {
  return (MENU_START_KEYS as readonly string[]).includes(code ?? '');
}

/**
 * Pure phase machine: 'menu' until the start is acknowledged, then 'racing'.
 * Exactly one transition is possible; afterwards `start()` is a no-op.
 */
export class MenuController {
  private phase: MenuPhase = 'menu';
  private destroyed = false;

  constructor(private readonly onStart: () => void) {}

  getPhase(): MenuPhase {
    return this.phase;
  }

  isRacing(): boolean {
    return this.phase === 'racing';
  }

  /**
   * Perform the one-way transition into the race. Returns true only on the
   * actual transition. If `onStart` throws the phase stays 'menu' so the
   * caller can retry.
   */
  start(): boolean {
    if (this.destroyed || this.phase !== 'menu') return false;
    this.onStart();
    this.phase = 'racing';
    return true;
  }

  /** Forbid further transitions (menu destroyed, e.g. the game unloaded). */
  destroy(): void {
    this.destroyed = true;
  }
}

export interface ToggleableElement {
  classList: {
    add(className: string): void;
    remove(className: string): void;
    contains(className: string): boolean;
  };
  setAttribute(name: string, value: string): void;
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: MenuKeyEvent) => void): void;
  removeEventListener(type: string, listener: (event: MenuKeyEvent) => void): void;
}

export interface MenuElements {
  root: ToggleableElement;
  startButton: EventTargetLike;
}

export interface MenuOptions {
  onStart: () => void;
  /** Key target for Enter/Space; defaults to `window`. Pass null to disable. */
  keydownTarget?: EventTargetLike | null;
  /** Element whose classList carries the menu-mode marker; defaults to body. */
  body?: ToggleableElement | null;
}

export class Menu {
  private readonly controller: MenuController;
  private readonly root: ToggleableElement;
  private readonly startButton: EventTargetLike;
  private readonly body: ToggleableElement | null;
  private readonly keydownTarget: EventTargetLike | null;
  private destroyed = false;

  private readonly clickListener = () => {
    this.start();
  };

  private readonly keydownListener = (event: MenuKeyEvent) => {
    if (!isStartKey(event.code)) return;
    // keep the focused START button / page from reacting to Space
    event.preventDefault?.();
    this.start();
  };

  constructor(elements: MenuElements, options: MenuOptions) {
    this.controller = new MenuController(options.onStart);
    this.root = elements.root;
    this.startButton = elements.startButton;
    this.body = options.body === undefined ? this.defaultBody() : options.body;
    this.keydownTarget = options.keydownTarget === undefined ? this.defaultKeyTarget() : options.keydownTarget;

    this.startButton.addEventListener('click', this.clickListener);
    this.keydownTarget?.addEventListener('keydown', this.keydownListener);
    this.show();
  }

  private defaultBody(): ToggleableElement | null {
    return typeof document !== 'undefined' && document.body ? (document.body as ToggleableElement) : null;
  }

  private defaultKeyTarget(): EventTargetLike | null {
    return typeof window !== 'undefined' ? (window as unknown as EventTargetLike) : null;
  }

  get phase(): MenuPhase {
    return this.controller.getPhase();
  }

  isRacing(): boolean {
    return this.controller.isRacing();
  }

  /** Hide the overlay after a successful start. */
  start(): boolean {
    const transitioned = this.controller.start();
    if (transitioned) this.hide();
    return transitioned;
  }

  show(): void {
    this.root.classList.remove('is-hidden');
    this.root.setAttribute('aria-hidden', 'false');
    this.body?.classList.add('menu-mode');
  }

  hide(): void {
    this.root.classList.add('is-hidden');
    this.root.setAttribute('aria-hidden', 'true');
    this.body?.classList.remove('menu-mode');
  }

  /** Detach all listeners and forbid any further transition. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.controller.destroy();
    this.startButton.removeEventListener('click', this.clickListener);
    this.keydownTarget?.removeEventListener('keydown', this.keydownListener);
  }
}
