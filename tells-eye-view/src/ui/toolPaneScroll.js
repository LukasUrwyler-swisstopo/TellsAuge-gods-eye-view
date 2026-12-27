/**
 * @file Pane "Werkzeuge": das gewählte Werkzeug zuoberst zeigen, mit seinem
 * Namen. Das Pane klappt beim Wählen oft erst auf, und Formulare wachsen,
 * während sie laden: darum wird kurz nachgeführt, bis alles steht oder der
 * Benutzer selbst scrollt.
 * @module ui/toolPaneScroll
 */
const FOLLOW_MS = 1200;
const USER_EVENTS = ['wheel', 'pointerdown', 'keydown', 'touchstart'];

function scrollerOf(node) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement)
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  return null;
}

/** Höhe des Pane-Kopfs, der beim Scrollen über dem Inhalt stehen bleibt. */
function stickyHead(scroller) {
  for (const head of scroller.querySelectorAll('.panel-header, .pp-header-row')) if (getComputedStyle(head).position === 'sticky') return head.offsetHeight;
  return 0;
}

/** Einmal ausrichten; unten kommt Platz dazu, wenn der Inhalt nicht reicht. */
export function alignToTop(item, host, scroller) {
  host.style.paddingBottom = '';
  // Unter dem festen Kopf des Pane, sonst verdeckt er den Namen des Werkzeugs.
  const head = stickyHead(scroller);
  host.style.setProperty('--tool-pane-head', `${head}px`);
  const delta = item.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (scroller.clientTop || 0) - head;
  const missing = scroller.scrollTop + delta - (scroller.scrollHeight - scroller.clientHeight);
  if (missing > 0) host.style.paddingBottom = `${Math.ceil(missing)}px`;
  scroller.scrollTop += delta;
}

let stop = null;
export function showToolOnTop(item, host) {
  stop?.();
  let running = true;
  const end = performance.now() + FOLLOW_MS;
  const quit = () => {
    running = false;
    for (const name of USER_EVENTS) window.removeEventListener(name, quit, true);
  };
  stop = quit;
  for (const name of USER_EVENTS) window.addEventListener(name, quit, { capture: true, passive: true });
  const step = () => {
    if (!running) return;
    const scroller = item.isConnected && item.getClientRects().length ? scrollerOf(item) : null;
    if (scroller) alignToTop(item, host, scroller);
    if (performance.now() < end) requestAnimationFrame(step);
    else quit();
  };
  step();
}
