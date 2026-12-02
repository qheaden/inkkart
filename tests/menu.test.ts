import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  Menu,
  MenuController,
  MENU_TITLE,
  MENU_START_KEYS,
  isStartKey,
  type ToggleableElement,
} from '../src/game/menu';

// ---------- minimal fake DOM -------------------------------------------------

class FakeClassList {
  private set = new Set<string>();
  add(...cs: string[]): void { for (const c of cs) this.set.add(c); }
  remove(...cs: string[]): void { for (const c of cs) this.set.delete(c); }
  contains(c: string): boolean { return this.set.has(c); }
}

class FakeElement {
  classList = new FakeClassList();
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<(e: any) => void>>();

  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  addEventListener(type: string, fn: (e: any) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, fn: (e: any) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  /** Simulate an event dispatch (test-only). */
  dispatch(type: string, event: any = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  countListeners(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeKeyEvent(code: string | undefined) {
  const calls: { preventDefault: number } = { preventDefault: 0 };
  return {
    event: {
      code,
      preventDefault: () => { calls.preventDefault++; },
    },
    calls,
  };
}

function makeHarness(onStart: () => void = () => {}) {
  const root = new FakeElement();
  const startButton = new FakeElement();
  const body = new FakeElement();
  const keyTarget = new FakeElement();
  const menu = new Menu(
    { root: root as unknown as ToggleableElement, startButton: startButton as any },
    { onStart, body: body as unknown as ToggleableElement, keydownTarget: keyTarget as any },
  );
  return { root, startButton, body, keyTarget, menu };
}

// ---------- pure phase machine ----------------------------------------------

describe('MenuController', () => {
  test('starts in the menu phase', () => {
    const controller = new MenuController(() => {});
    expect(controller.getPhase()).toBe('menu');
    expect(controller.isRacing()).toBe(false);
  });

  test('start() performs the one-way transition exactly once', () => {
    let calls = 0;
    const controller = new MenuController(() => { calls++; });

    expect(controller.start()).toBe(true);
    expect(controller.getPhase()).toBe('racing');
    expect(controller.isRacing()).toBe(true);
    expect(calls).toBe(1);

    expect(controller.start()).toBe(false);
    expect(controller.start()).toBe(false);
    expect(calls).toBe(1); // still once — no re-trigger
    expect(controller.getPhase()).toBe('racing');
  });

  test('a throwing onStart keeps the menu phase and surfaces the error', () => {
    let attempts = 0;
    const controller = new MenuController(() => {
      attempts++;
      if (attempts === 1) throw new Error('boom');
    });

    expect(() => controller.start()).toThrow('boom');
    expect(controller.getPhase()).toBe('menu'); // phase not flipped
    expect(controller.start()).toBe(true); // retry succeeds
    expect(attempts).toBe(2);
  });

  test('destroy() makes start() a permanent no-op', () => {
    let calls = 0;
    const controller = new MenuController(() => { calls++; });
    controller.destroy();
    expect(controller.start()).toBe(false);
    expect(calls).toBe(0);
    expect(controller.getPhase()).toBe('menu'); // destroy does not fake a race
  });

  test('destroy() is idempotent', () => {
    const controller = new MenuController(() => {});
    controller.destroy();
    expect(() => controller.destroy()).not.toThrow();
    expect(controller.getPhase()).toBe('menu');
  });

  test('MENU_TITLE is the product name', () => {
    expect(MENU_TITLE).toBe('InkKart');
  });
});

describe('isStartKey', () => {
  test('Enter and Space start the race', () => {
    expect(isStartKey('Enter')).toBe(true);
    expect(isStartKey('Space')).toBe(true);
  });

  test('every other key is ignored', () => {
    for (const code of ['KeyW', 'KeyR', 'ArrowUp', 'ArrowLeft', 'Digit1', 'KeyQ', 'Escape', '', undefined]) {
      expect(isStartKey(code)).toBe(false);
    }
  });

  test('the exported key list matches the behavior', () => {
    expect([...MENU_START_KEYS]).toEqual(['Enter', 'Space']);
    for (const code of MENU_START_KEYS) expect(isStartKey(code)).toBe(true);
  });
});

// ---------- DOM-bound menu ---------------------------------------------------

describe('Menu', () => {
  test('construction shows the overlay and marks the body menu-mode', () => {
    const { root, body } = makeHarness();
    expect(root.classList.contains('is-hidden')).toBe(false);
    expect(root.attrs.get('aria-hidden')).toBe('false');
    expect(body.classList.contains('menu-mode')).toBe(true);
  });

  test('clicking the start button starts the race and hides the overlay', () => {
    let calls = 0;
    const { root, body, startButton, menu } = makeHarness(() => { calls++; });
    startButton.dispatch('click');

    expect(calls).toBe(1);
    expect(menu.phase).toBe('racing');
    expect(root.classList.contains('is-hidden')).toBe(true);
    expect(root.attrs.get('aria-hidden')).toBe('true');
    expect(body.classList.contains('menu-mode')).toBe(false);
  });

  test('repeated clicks after the start do not re-trigger the race', () => {
    let calls = 0;
    const { startButton, menu } = makeHarness(() => { calls++; });
    startButton.dispatch('click');
    startButton.dispatch('click');
    startButton.dispatch('click');
    expect(calls).toBe(1);
    expect(menu.isRacing()).toBe(true);
  });

  test('Enter keydown starts the race and hides the overlay', () => {
    let calls = 0;
    const { root, keyTarget, menu } = makeHarness(() => { calls++; });
    const { event } = makeKeyEvent('Enter');
    keyTarget.dispatch('keydown', event);

    expect(calls).toBe(1);
    expect(menu.phase).toBe('racing');
    expect(root.classList.contains('is-hidden')).toBe(true);
  });

  test('Space keydown starts the race AND prevents the default page action', () => {
    let calls = 0;
    const { keyTarget, menu } = makeHarness(() => { calls++; });
    const { event, calls: keyCalls } = makeKeyEvent('Space');
    keyTarget.dispatch('keydown', event);

    expect(calls).toBe(1);
    expect(keyCalls.preventDefault).toBe(1);
    expect(menu.isRacing()).toBe(true);
  });

  test('non-start keys do nothing and are not prevented', () => {
    let calls = 0;
    const { keyTarget, root, menu } = makeHarness(() => { calls++; });
    for (const code of ['KeyW', 'KeyR', 'ArrowUp', 'Escape']) {
      const { event, calls: keyCalls } = makeKeyEvent(code);
      keyTarget.dispatch('keydown', event);
      expect(keyCalls.preventDefault).toBe(0);
    }
    expect(calls).toBe(0);
    expect(menu.phase).toBe('menu');
    expect(root.classList.contains('is-hidden')).toBe(false);
  });

  test('a click followed by an Enter keydown still starts exactly once', () => {
    let calls = 0;
    const { root, startButton, keyTarget, menu } = makeHarness(() => { calls++; });
    startButton.dispatch('click'); // e.g. the button is focused: native Enter click
    keyTarget.dispatch('keydown', makeKeyEvent('Enter').event);

    expect(calls).toBe(1);
    expect(menu.isRacing()).toBe(true);
    expect(root.classList.contains('is-hidden')).toBe(true);
  });

  test('events after the race has started are ignored (no un-hide, no re-trigger)', () => {
    let calls = 0;
    const { root, startButton, keyTarget } = makeHarness(() => { calls++; });
    startButton.dispatch('click');
    keyTarget.dispatch('keydown', makeKeyEvent('Space').event);
    keyTarget.dispatch('keydown', makeKeyEvent('Enter').event);
    startButton.dispatch('click');

    expect(calls).toBe(1);
    expect(root.classList.contains('is-hidden')).toBe(true);
    expect(root.attrs.get('aria-hidden')).toBe('true');
  });

  test('destroy() detaches listeners and forbids any further transition', () => {
    let calls = 0;
    const { startButton, keyTarget, menu } = makeHarness(() => { calls++; });
    expect(startButton.countListeners('click')).toBe(1);
    expect(keyTarget.countListeners('keydown')).toBe(1);

    menu.destroy();

    expect(startButton.countListeners('click')).toBe(0);
    expect(keyTarget.countListeners('keydown')).toBe(0);

    startButton.dispatch('click');
    keyTarget.dispatch('keydown', makeKeyEvent('Enter').event);
    expect(calls).toBe(0);
    expect(menu.isRacing()).toBe(false); // destroy must not fake a race start
  });

  test('destroy() is idempotent', () => {
    const { menu } = makeHarness();
    menu.destroy();
    expect(() => menu.destroy()).not.toThrow();
    expect(menu.isRacing()).toBe(false);
  });

  test('a throwing onStart leaves the menu visible so the player can retry', () => {
    let attempts = 0;
    const { root, startButton, menu } = makeHarness(() => {
      attempts++;
      if (attempts === 1) throw new Error('boom');
    });

    expect(() => startButton.dispatch('click')).toThrow('boom');
    expect(menu.phase).toBe('menu');
    expect(root.classList.contains('is-hidden')).toBe(false); // still shown
    expect(root.attrs.get('aria-hidden')).toBe('false');

    startButton.dispatch('click'); // retry succeeds
    expect(menu.isRacing()).toBe(true);
    expect(root.classList.contains('is-hidden')).toBe(true);
  });

  test('works without a body element (no crash, overlay still hides)', () => {
    const root = new FakeElement();
    const startButton = new FakeElement();
    const keyTarget = new FakeElement();
    const menu = new Menu(
      { root: root as unknown as ToggleableElement, startButton: startButton as any },
      { onStart: () => {}, keydownTarget: keyTarget as any, body: null },
    );

    expect(() => menu.show()).not.toThrow();
    menu.start();
    expect(root.classList.contains('is-hidden')).toBe(true);
    expect(menu.isRacing()).toBe(true);
  });

  test('show() is idempotent and restores an unhidden overlay', () => {
    const { root, menu } = makeHarness();
    menu.start(); // races and hides
    expect(root.classList.contains('is-hidden')).toBe(true);

    menu.show();
    expect(root.classList.contains('is-hidden')).toBe(false);
    expect(root.attrs.get('aria-hidden')).toBe('false');
  });
});

// ---------- shipped markup: the menu must actually ship with the game -------

describe('shipped menu markup', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const mainTs = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

  test('the overlay exists and carries the product title in large letters', () => {
    const titleMatch = html.match(/<h1[^>]*id="menu-title"[^>]*>([^<]*)<\/h1>/);
    expect(titleMatch).not.toBeNull();
    expect(titleMatch![1]!.trim()).toBe(MENU_TITLE);
    expect(html).toMatch(/id="menu"/);
    expect(html).toMatch(/class="[^"]*menu-title/);
  });

  test('a START button ships and is wired to the menu module', () => {
    expect(html).toMatch(/<button[^>]*id="menu-start"[^>]*type="button"/);
    expect(mainTs).toContain("getElementById('menu')");
    expect(mainTs).toContain("getElementById('menu-start')");
  });

  test('the overlay is a labelled modal dialog', () => {
    const tag = html.match(/<div[^>]*id="menu"[^>]*>/);
    expect(tag).not.toBeNull();
    expect(tag![0]).toMatch(/role="dialog"/);
    expect(tag![0]).toMatch(/aria-modal="true"/);
    expect(tag![0]).toMatch(/aria-labelledby="menu-title"/);
  });

  test('the menu hides HUD and touch controls while it is up', () => {
    expect(html).toMatch(/body\.menu-mode[^{]*\.hud/);
    expect(html).toMatch(/body\.menu-mode[^{]*#touch-controls/);
  });
});
