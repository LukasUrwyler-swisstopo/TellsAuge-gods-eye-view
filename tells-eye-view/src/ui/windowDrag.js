import { computed, onBeforeUnmount, ref } from 'vue';

/**
 * @file Ein Pop-up an der Titelzeile verschieben (ToolWindow.vue, BatchDialog.vue).
 * @module ui/windowDrag
 * @param {import('vue').Ref<HTMLElement|null>} root das Fenster
 * @returns {{style: import('vue').ComputedRef<object>, onDown: (event: PointerEvent) => void}}
 */
export function useWindowDrag(root) {
  const place = ref(null);
  const style = computed(() => (place.value ? { left: `${place.value.x}px`, top: `${place.value.y}px`, transform: 'none' } : {}));
  let drag = null;
  function onMove(event) {
    // Die Titelzeile bleibt immer erreichbar.
    place.value = {
      x: Math.min(window.innerWidth - 80, Math.max(80 - root.value.offsetWidth, event.clientX - drag.dx)),
      y: Math.min(window.innerHeight - 40, Math.max(0, event.clientY - drag.dy)),
    };
  }
  function onUp() {
    window.removeEventListener('pointermove', onMove);
  }
  function onDown(event) {
    if (event.button !== 0 || event.target.closest('button')) return;
    const box = root.value.getBoundingClientRect();
    drag = { dx: event.clientX - box.left, dy: event.clientY - box.top };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    event.preventDefault();
  }
  onBeforeUnmount(() => {
    onUp();
    window.removeEventListener('pointerup', onUp);
  });
  return { style, onDown };
}
