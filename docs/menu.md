# Main Menu

The arcade-styled overlay shown before the race starts: a large gradient
**InkKart** title at the top, a subtitle, a pulsing START button, and a blinking
"PRESS ENTER OR CLICK START" hint. It covers the game scene (blurred, scanned
backdrop) while the engine idles behind it as a backdrop.

**Source:** `src/game/menu.ts` (pure phase machine + DOM binding) + the static
overlay in `index.html`
**Tests:** `tests/menu.test.ts`

## Behavior

- On load the engine runs in the `menu` phase: the scene renders but the kart,
  opponents and camera hold still, no sound plays, and the HUD/touch controls
  are hidden (`body.menu-mode`).
- Clicking **START** or pressing **Enter** / **Space** starts the race:
  the menu hides itself, the engine unlocks the audio context (a user gesture),
  clears any held keys, resets the kart/opponents/timer, and enters the
  countdown as usual. Pressing Space is also `preventDefault()`ed so the page
  does not scroll and the focused button does not re-fire.
- Starts are idempotent: exactly one transition is performed. Re-clicking or
  re-pressing after the race has begun is a no-op. If the `onStart` callback
  throws, the phase stays `menu` (the overlay stays visible) and the player
  may retry.
- The R-reset key stays disabled while the menu is up.

## Structure

- `MenuController` — pure, DOM-free one-way phase machine (`menu` → `racing`).
  `start()` returns true only on the actual transition and forbids double
  starts (`destroy()` locks the machine permanently). Kept DOM-free so the
  lifecycle is testable in `bun:test`.
- `Menu` — DOM binding. Shows the overlay on construction, attaches the click
  listener to `#menu-start` and the keydown listener to `window` (or an
  injected target), hides itself (`.is-hidden` + `aria-hidden` + removes
  `body.menu-mode`) on start, and detaches everything on `destroy()`.
- `isStartKey()` — the single source of truth for which key codes start the
  race (`Enter`, `Space`); exported as `MENU_START_KEYS`.

The DOM-facing class uses a narrow interface (`ToggleableElement`,
`EventTargetLike`) rather than full DOM types, so it can be driven by a small
fake in tests.

## Accessibility

The overlay is a `role="dialog"` with `aria-modal="true"` and
`aria-labelledby="menu-title"`. It is fully keyboard-operable (the START button
is focusable and activates via Enter/Space), the button has a visible
`:focus-visible` outline, and `prefers-reduced-motion` disables the pulse and
blink animations.
