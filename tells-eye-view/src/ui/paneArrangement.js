import { t } from '../i18n/index.js';
import { isArcgisTheme } from './arcgisTheme.js';

/**
 * @file Panes nach eigenem Geschmack (Layout ArcGIS Pro, Vorgabe von Lukas
 * 2026-12-27):
 *
 * - Breite: den Rand zwischen Pane und Karte ziehen (Doppelklick: Standard,
 *   Pfeiltasten bei Tastaturfokus).
 * - Anordnung: ein Register mit der Maus an eine andere Stelle ziehen, auch auf
 *   die andere Seite (Tastatur: Alt+Umschalt+Pfeil).
 *
 * Beides gilt auch nach dem Neustart (localStorage).
 * @module ui/paneArrangement
 */
const STORAGE_KEY = 'gev-pane-arrangement';
export const DEFAULT_WIDTH = Object.freeze({ left: 324, right: 344 });
export const MIN_WIDTH = 240;
/** So weit muss die Maus gehen, damit aus dem Klick ein Verschieben wird. */
const DRAG_START_PX = 6;
const STACK_IDS = Object.freeze({ left: 'left-panel-stack', right: 'right-context-rail' });

/** Breite einer Pane: mindestens lesbar, höchstens 45 % des Fensters (wie arcgis.css). */
export const clampWidth = (width, viewport) => Math.round(Math.min(Math.max(MIN_WIDTH, width), Math.max(MIN_WIDTH, viewport * 0.45)));

/**
 * Stelle, an der ein Register landet: vor dem ersten, dessen Mitte hinter der
 * Maus liegt.
 * @param {{left: number, top: number, width: number, height: number}[]} boxes
 * @param {{x: number, y: number}} point
 * @param {boolean} vertical senkrechter Streifen (keine Pane offen)
 */
export function dropIndex(boxes, point, vertical) {
  const index = boxes.findIndex((box) => (vertical ? point.y < box.top + box.height / 2 : point.x < box.left + box.width / 2));
  return index < 0 ? boxes.length : index;
}

/**
 * Gespeicherte Reihenfolge auf die vorhandenen Register anwenden. Neue (nicht
 * gespeicherte) bleiben auf ihrer Seite hinter ihrem bisherigen Vorgänger.
 * @param {{left: string[], right: string[]}} current
 * @param {{left?: string[], right?: string[]}|null} saved
 */
export function arrange(current, saved) {
  if (!saved) return current;
  const all = new Set([...current.left, ...current.right]);
  const placed = new Set();
  const take = (list) => (Array.isArray(list) ? list : []).filter((id) => all.has(id) && !placed.has(id) && placed.add(id));
  const next = { left: take(saved.left), right: take(saved.right) };
  for (const side of ['left', 'right'])
    current[side].forEach((id, index) => {
      if (placed.has(id)) return;
      const before = next[side].indexOf(current[side][index - 1]);
      next[side].splice(before + 1, 0, id);
      placed.add(id);
    });
  return next;
}

/**
 * @param {object} options
 * @param {(panelId: string, collapsed: boolean, options?: object) => void} options.setPanelCollapsed
 * @param {Document} [options.doc]
 * @param {Storage|null} [options.storage]
 */
export function initPaneArrangement({ setPanelCollapsed, doc = globalThis.document, storage = globalThis.localStorage }) {
  const win = doc.defaultView;
  const stacks = { left: doc.getElementById(STACK_IDS.left), right: doc.getElementById(STACK_IDS.right) };
  if (!stacks.left || !stacks.right) return { destroy() {} };
  let saved = {};
  try {
    saved = JSON.parse(storage?.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    saved = {};
  }
  const save = () => {
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      /* Speicher gesperrt: nur für diese Sitzung */
    }
  };
  const cleanups = [];
  const on = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  };

  // ── Anordnung ─────────────────────────────────────────────────────────
  const panelsOf = (side) => [...stacks[side].children].filter((panel) => panel.matches('[data-panel-id]'));
  const order = () => ({ left: panelsOf('left').map((panel) => panel.id), right: panelsOf('right').map((panel) => panel.id) });
  const wanted = arrange(order(), saved.order);
  for (const side of ['left', 'right'])
    if (wanted[side].join() !== order()[side].join()) for (const id of wanted[side]) stacks[side].append(doc.getElementById(id));

  /** Register `id` auf `side` vor `beforeId` (null: zuletzt) setzen. */
  function move(id, side, beforeId = null) {
    const panel = doc.getElementById(id);
    if (!panel || beforeId === id) return;
    // Je Seite ist nur eine Pane offen: zu, verschieben, dort wieder auf.
    const changesSide = panel.parentElement !== stacks[side];
    const open = !panel.classList.contains('collapsed');
    if (changesSide && open) setPanelCollapsed(id, true, { persist: false, syncShare: false });
    const before = beforeId ? doc.getElementById(beforeId) : null;
    if (before && before.parentElement === stacks[side]) before.before(panel);
    else {
      const last = panelsOf(side).filter((entry) => entry !== panel).at(-1);
      if (last) last.after(panel);
      else stacks[side].append(panel);
    }
    if (changesSide && open) setPanelCollapsed(id, false, { explicit: true });
    saved.order = order();
    save();
  }

  const sideOf = (element) => (stacks.left.contains(element) ? 'left' : 'right');
  const itemsOf = (side) => [...stacks[side].querySelectorAll('.gev-panel-rail [data-rail-item]')];
  let drag = null;
  let ghost = null;
  let marker = null;
  let swallowClick = false;

  function target(event) {
    const side = event.clientX < win.innerWidth / 2 ? 'left' : 'right';
    const items = itemsOf(side).filter((item) => item.dataset.railItem !== drag.id);
    const vertical = !stacks[side].querySelector('.ui-rail__item--on');
    const boxes = items.map((item) => item.getBoundingClientRect());
    const index = dropIndex(boxes, { x: event.clientX, y: event.clientY }, vertical);
    return { side, vertical, boxes, index, beforeId: items[index]?.dataset.railItem ?? null };
  }
  function showTarget(event) {
    const { side, vertical, boxes, index } = target(event);
    const next = boxes[index];
    const last = boxes.at(-1);
    const stack = stacks[side].getBoundingClientRect();
    const box = next ?? last ?? { left: stack.left, top: stack.bottom - 28, width: stack.width, height: 28 };
    const end = !next && last;
    Object.assign(marker.style, vertical
      ? { left: `${box.left}px`, top: `${(end ? box.top + box.height : box.top) - 1}px`, width: `${box.width}px`, height: '3px' }
      : { left: `${(end ? box.left + box.width : box.left) - 1}px`, top: `${box.top}px`, width: '3px', height: `${box.height}px` });
    Object.assign(ghost.style, { left: `${event.clientX + 12}px`, top: `${event.clientY - 26}px` });
  }
  function endDrag() {
    ghost?.remove();
    marker?.remove();
    ghost = marker = drag = null;
    doc.documentElement.classList.remove('is-moving-pane');
  }
  on(doc, 'pointerdown', (event) => {
    swallowClick = false;
    const item = event.button === 0 && isArcgisTheme() ? event.target?.closest?.('.gev-panel-rail [data-rail-item]') : null;
    if (item) drag = { id: item.dataset.railItem, label: item.getAttribute('aria-label') || '', x: event.clientX, y: event.clientY };
  });
  on(doc, 'pointermove', (event) => {
    if (!drag) return;
    if (!ghost) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_START_PX) return;
      ghost = doc.createElement('div');
      ghost.className = 'pane-tab-ghost';
      ghost.textContent = drag.label;
      marker = doc.createElement('div');
      marker.className = 'pane-tab-marker';
      doc.body.append(ghost, marker);
      doc.documentElement.classList.add('is-moving-pane');
    }
    event.preventDefault();
    showTarget(event);
  });
  on(doc, 'pointerup', (event) => {
    if (drag && ghost) {
      const { side, beforeId } = target(event);
      const { id } = drag;
      swallowClick = true;
      endDrag();
      move(id, side, beforeId);
    } else drag = null;
  });
  on(doc, 'pointercancel', endDrag);
  // Das Loslassen gehört zum Verschieben: das Register nicht auf- oder zuklappen.
  on(doc, 'click', (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  on(doc, 'keydown', (event) => {
    if (event.key === 'Escape' && ghost) {
      event.stopPropagation();
      swallowClick = true;
      endDrag();
      return;
    }
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    const item = step && event.altKey && event.shiftKey ? event.target?.closest?.('.gev-panel-rail [data-rail-item]') : null;
    if (!item) return;
    event.preventDefault();
    const side = sideOf(item);
    const ids = itemsOf(side).map((entry) => entry.dataset.railItem);
    const at = ids.indexOf(item.dataset.railItem);
    const id = item.dataset.railItem;
    if (step > 0 && at === ids.length - 1) {
      if (side === 'left') move(id, 'right', itemsOf('right')[0]?.dataset.railItem ?? null);
    } else if (step < 0 && at === 0) {
      if (side === 'right') move(id, 'left', null);
    } else move(id, side, step < 0 ? ids[at - 1] : (ids[at + 2] ?? null));
    win.requestAnimationFrame(() => [...itemsOf('left'), ...itemsOf('right')].find((entry) => entry.dataset.railItem === id)?.focus());
  }, true);

  // ── Breite ────────────────────────────────────────────────────────────
  const handles = {};
  const widthOf = (side) => saved.width?.[side] ?? DEFAULT_WIDTH[side];
  function setWidth(side, width, keep = true) {
    const next = width === null ? null : clampWidth(width, win.innerWidth);
    saved.width = { ...saved.width, [side]: next ?? undefined };
    if (next === null) doc.documentElement.style.removeProperty(`--agp-${side}-open`);
    else doc.documentElement.style.setProperty(`--agp-${side}-open`, `${next}px`);
    handles[side]?.setAttribute('aria-valuenow', String(widthOf(side)));
    if (keep) save();
  }
  for (const side of ['left', 'right']) {
    const handle = doc.createElement('div');
    handle.className = `pane-resizer pane-resizer--${side}`;
    handle.tabIndex = 0;
    handle.title = t('Drag to change the width; double-click for the default');
    for (const [name, value] of Object.entries({ role: 'separator', 'aria-orientation': 'vertical', 'aria-label': t('Width of the pane'), 'aria-valuemin': MIN_WIDTH }))
      handle.setAttribute(name, String(value));
    handles[side] = handle;
    stacks[side].append(handle);
    cleanups.push(() => handle.remove());
    const at = (event) => (side === 'left' ? event.clientX : win.innerWidth - event.clientX);
    let grab = null;
    on(handle, 'pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      grab = at(event) - stacks[side].getBoundingClientRect().width;
      handle.setPointerCapture?.(event.pointerId);
      handle.classList.add('is-active');
    });
    on(handle, 'pointermove', (event) => {
      if (grab !== null) setWidth(side, at(event) - grab, false);
    });
    const release = () => {
      if (grab === null) return;
      grab = null;
      handle.classList.remove('is-active');
      save();
    };
    on(handle, 'pointerup', release);
    on(handle, 'pointercancel', release);
    on(handle, 'dblclick', () => setWidth(side, null));
    on(handle, 'keydown', (event) => {
      const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
      if (!step || event.altKey) return;
      event.preventDefault();
      setWidth(side, widthOf(side) + (side === 'left' ? step : -step));
    });
    if (Number.isFinite(saved.width?.[side])) setWidth(side, saved.width[side], false);
    else handle.setAttribute('aria-valuenow', String(DEFAULT_WIDTH[side]));
  }

  return {
    move,
    setWidth,
    destroy() {
      endDrag();
      for (const cleanup of cleanups) cleanup();
      for (const side of ['left', 'right']) doc.documentElement.style.removeProperty(`--agp-${side}-open`);
    },
  };
}
