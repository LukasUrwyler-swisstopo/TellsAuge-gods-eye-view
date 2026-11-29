import { onBeforeUnmount, onMounted, ref } from 'vue';

/**
 * @file Ob das Layout "ArcGIS Pro" aktiv ist (`<html data-ui-theme="arcgis">`,
 * gesetzt von hudLayouts.js), und ein Abo auf Wechsel. Die rechten Register
 * von "Tell’s Auge" (Layer-Kontext, Layer-Register) gelten nur dort.
 * @module ui/arcgisTheme
 */

const rootElement = () => globalThis.document?.documentElement ?? null;

/** @returns {boolean} */
export const isArcgisTheme = (root = rootElement()) =>
  root?.dataset?.uiTheme === 'arcgis';

/**
 * @param {(arcgis: boolean) => void} listener Bei jedem Wechsel des Layouts.
 * @returns {() => void} Abmelden.
 */
export function subscribeArcgisTheme(listener, root = rootElement()) {
  if (!root || typeof MutationObserver === 'undefined') return () => {};
  let last = isArcgisTheme(root);
  const observer = new MutationObserver(() => {
    const now = isArcgisTheme(root);
    if (now === last) return;
    last = now;
    listener(now);
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-ui-theme'] });
  return () => observer.disconnect();
}

/** Vue: ein Ref, das dem Layout folgt. */
export function useArcgisTheme() {
  const arcgis = ref(isArcgisTheme());
  let off = null;
  onMounted(() => {
    arcgis.value = isArcgisTheme();
    off = subscribeArcgisTheme((now) => {
      arcgis.value = now;
    });
  });
  onBeforeUnmount(() => off?.());
  return arcgis;
}
