import { GameEngine } from './game/engine';
import { Menu } from './game/menu';

const container = document.getElementById('game');
if (!container) throw new Error('missing #game container');

const engine = new GameEngine(container);

const menuRoot = document.getElementById('menu');
const startButton = document.getElementById('menu-start');
if (!menuRoot || !startButton) throw new Error('missing menu elements (#menu, #menu-start)');

const menu = new Menu(
  { root: menuRoot, startButton },
  { onStart: () => engine.beginRace() },
);

// reset key (disabled while the menu is up)
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR' && menu.phase !== 'menu') engine.reset();
});

// clean shutdown (prevents double-engine leaks in hot reload / tests)
window.addEventListener('beforeunload', () => {
  menu.destroy();
  engine.destroy();
});

engine.start();

// global for debugging
(window as unknown as Record<string, unknown>).__kartDebug = {
  getSnapshot: () => engine.getSnapshot(),
  menuPhase: () => menu.phase,
};
