// "Ort suchen" (openOnHover: false) geht nur per Klick auf, nicht beim Überfahren.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHoverDisclosure } from './panelDisclosure.js';

function setup(openOnHover) {
  const target = () => {
    const listeners = {};
    return {
      addEventListener: (type, fn) => (listeners[type] = fn),
      removeEventListener: () => {},
      fire: (type, event = {}) => listeners[type]?.({ preventDefault() {}, stopPropagation() {}, ...event }),
    };
  };
  const timers = [];
  const window = { setTimeout: (fn) => timers.push(fn), clearTimeout: () => {}, performance: { now: () => 10_000 } };
  let collapsed = true;
  const panel = { ...target(), ownerDocument: { defaultView: window, activeElement: null }, matches: () => true, contains: () => false, classList: { contains: (name) => name === 'collapsed' && collapsed } };
  const disclosure = target();
  createHoverDisclosure({ panel, disclosure, openOnHover, onChange: (next) => (collapsed = next), onEscape: () => {} });
  return { panel, disclosure, isOpen: () => !collapsed, run: () => timers.splice(0).forEach((fn) => fn()) };
}
const inside = (selector) => ({ target: { closest: (query) => (query.includes(selector) ? {} : null) } });

test('Suchfenster: Überfahren und Nachbar-Werkzeuge öffnen nicht, der Klick schon', () => {
  const tray = setup(false);
  tray.panel.fire('pointerenter', { pointerType: 'mouse' });
  tray.run();
  assert.equal(tray.isOpen(), false);
  tray.panel.fire('click', inside('.analysis-tool'));
  assert.equal(tray.isOpen(), false);
  tray.disclosure.fire('click', { detail: 1 });
  assert.equal(tray.isOpen(), true);
});

test('Andere Leisten öffnen weiter beim Überfahren', () => {
  const tray = setup(true);
  tray.panel.fire('pointerenter', { pointerType: 'mouse' });
  tray.run();
  assert.equal(tray.isOpen(), true);
});
