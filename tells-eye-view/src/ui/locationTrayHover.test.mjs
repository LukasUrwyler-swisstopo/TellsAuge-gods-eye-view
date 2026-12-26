// "Ort suchen" über die echte PanelChrome: die Lupe öffnet nur per Klick.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelChrome } from './panelChrome.js';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

test('PanelChrome reicht openOnHover weiter: Überfahren öffnet die Suche nicht', async () => {
  document.body.innerHTML =
    '<div id="location-bar" class="collapsed"><button data-dock-toggle-target="location-bar"></button></div>';
  const panel = document.getElementById('location-bar');
  panel.matches = () => true; // der Mauszeiger steht darauf
  const chrome = Object.assign(Object.create(PanelChrome.prototype), {
    setPanelCollapsed: (_id, collapsed) => panel.classList.toggle('collapsed', collapsed),
  });
  const enter = () => {
    const event = new Event('pointerenter');
    event.pointerType = 'mouse';
    panel.dispatchEvent(event);
  };
  chrome._initAutoHoverPanel('location-bar', { openOnHover: false, openDelayMs: 1 });
  enter();
  await wait(30);
  assert.ok(panel.classList.contains('collapsed'), 'Überfahren');
  panel.querySelector('button').click();
  assert.ok(!panel.classList.contains('collapsed'), 'Klick');
  // Gegenprobe: ohne die Option öffnet das Überfahren.
  panel.classList.add('collapsed');
  chrome._initAutoHoverPanel('location-bar', { openDelayMs: 1 });
  enter();
  await wait(30);
  assert.ok(!panel.classList.contains('collapsed'));
  chrome._hoverPanelControls.get('location-bar').destroy();
});
