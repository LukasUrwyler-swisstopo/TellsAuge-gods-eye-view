import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t } from '../i18n/index.js';
import { useDisplayStore } from './stores/display.js';
import { useGlobeActionsStore } from './stores/globeActions.js';
import { useWorkspaceStore } from './stores/workspace.js';
import { activateTool } from './toolExclusivity.js';
import { revealToolPane } from './stores/toolPane.js';

/**
 * @file Die Werkzeuge des Ribbons (Layout ArcGIS Pro) an einer Stelle: die
 * Ribbon-Gruppen (AnalysisRibbon.vue, GeoprocessingRibbon.vue, DataRibbon.vue)
 * und der Bereich "Werkzeuge" (ToolCatalog.vue) zeigen dieselben Knöpfe.
 * Ein neues Werkzeug wählt die anderen ab (toolExclusivity.js).
 * @module ui/ribbonTools
 */

/**
 * Werkzeuge mit Einstellungen im Bereich "Werkzeuge": Wählt man sie im
 * Ribbon, öffnet sich das Pane und das Werkzeug klappt dort auf.
 */
export const PANE_TOOLS = Object.freeze(
  new Set(['coordinate-entry', 'measure', 'swipe', 'stac-monitor', 'profile', 'dsm-diff', 'map-layout', 'draw']),
);

/**
 * Suche-Werkzeuge: Im Ribbon gewählt, bleibt das Contents Pane aktiv (kein
 * Wechsel ins Pane "Werkzeuge"); "Koordinaten" erscheint dann als Pop-up
 * unter dem Ribbon (CommandDockView.vue), "STAC - Item/Asset" als Register.
 */
export const STAY_IN_CONTENTS = Object.freeze(new Set(['stac-monitor', 'coordinate-entry']));

/** Reihenfolge der Gruppen wie im Ribbon. */
export const TOOL_GROUPS = Object.freeze(['search', 'analysis', 'geoprocessing', 'create', 'data', 'share']);

/**
 * Die Werkzeuge je Ribbon-Gruppe, als Vue-`computed` (Beschriftung in der
 * aktuellen Sprache, `pressed` = aktiv).
 * @returns {Record<string, import('vue').ComputedRef<Array<{id: string, icon: string,
 *   label: string, title: string, pressed: boolean, run: () => void}>>>}
 */
export function useRibbonTools() {
  const display = useDisplayStore();
  const workspace = useWorkspaceStore();
  const globe = useGlobeActionsStore();
  const { probe, dsmDiff, profileTool, measure, swipe, assetExport, coordinateEntry, mapLayout } = storeToRefs(display);
  const { active, tabs } = storeToRefs(workspace);
  // Ein Register "STAC - Item/Asset 1, 2 …" ist vorne.
  const stacActive = computed(() => tabs.value.find((tab) => tab.id === active.value)?.kind === 'stac-monitor');
  const context = { display, workspace };
  // Aktiv: der Knopf schaltet es aus; sonst die anderen abwählen und öffnen.
  // Mit Einstellungen: das Pane "Werkzeuge" öffnet sich beim Wählen.
  const toggle = (id, isOpen, openAction, closeAction = openAction, arg) => {
    if (isOpen) {
      display.act(closeAction, arg);
      return;
    }
    activateTool(id, () => display.act(openAction, arg), context);
    if (PANE_TOOLS.has(id) && !STAY_IN_CONTENTS.has(id)) revealToolPane(id);
  };

  // Suche: "STAC - Item/Asset" zuerst, vor "Ort / Suche" (Vorgabe von Lukas;
  // im Ribbon steht der Knopf in CommandDockView.vue).
  const search = computed(() => [
    {
      id: 'stac-monitor',
      icon: 'monitoring',
      label: t('STAC - Item/Asset'),
      title: t('Items and assets of the STAC collection ch.swisstopo.spezialbefliegungen (PROD)'),
      pressed: stacActive.value,
      // Aktiv: zurück zur Karte (openStacMonitor schaltet um).
      run: () => toggle('stac-monitor', stacActive.value, 'openStacMonitor'),
    },
    {
      id: 'coordinate-entry',
      icon: 'pin_drop',
      label: t('Coordinates'),
      title: t('Enter coordinates (WGS 84, LV95 or LV03) and fly there'),
      pressed: Boolean(coordinateEntry.value?.open),
      run: () => toggle('coordinate-entry', coordinateEntry.value?.open, 'toggleCoordinateEntry'),
    },
  ]);

  const analysis = computed(() => [
    {
      id: 'data-info',
      icon: 'info',
      label: t('Data info'),
      title: t('Click a dataset on the map to see its source, state and links'),
      pressed: probe.value?.active === 'data-info',
      run: () => toggle('data-info', probe.value?.active === 'data-info', 'toggleProbe', 'toggleProbe', 'data-info'),
    },
    {
      id: 'coordinates',
      icon: 'my_location',
      label: t('Info XYZ'),
      title: t('Click a point to read its coordinates and height'),
      pressed: probe.value?.active === 'coordinates',
      run: () => toggle('coordinates', probe.value?.active === 'coordinates', 'toggleProbe', 'toggleProbe', 'coordinates'),
    },
    // Messen und Swipe gehören zur Analyse (Vorgabe von Lukas).
    {
      id: 'measure',
      icon: 'straighten',
      label: t('Measure'),
      title: t('Measure a distance or an area, with the reference system of every value'),
      pressed: Boolean(measure.value?.open),
      run: () => toggle('measure', measure.value?.open, 'openMeasure', 'closeMeasure'),
    },
    {
      id: 'swipe',
      icon: 'compare',
      label: t('Swipe'),
      title: t('Compare two images left and right of a movable divider'),
      pressed: Boolean(swipe.value?.open),
      run: () => toggle('swipe', swipe.value?.open, 'openSwipe', 'closeSwipe'),
    },
  ]);

  const geoprocessing = computed(() => [
    {
      id: 'profile',
      icon: 'show_chart',
      label: t('Elevation profile'),
      title: t('Draw a line and show the terrain and the DSMs of all years along it'),
      pressed: Boolean(profileTool.value?.dialog?.open),
      run: () => toggle('profile', profileTool.value?.dialog?.open, 'openProfileTool', 'closeProfileTool'),
    },
    {
      id: 'dsm-diff',
      icon: 'difference',
      label: t('DSM difference'),
      title: t('DSM-1 minus DSM-2 of two flights (DoD), as a temporary layer and COG/TIFF'),
      pressed: Boolean(dsmDiff.value?.open),
      run: () => toggle('dsm-diff', dsmDiff.value?.open, 'openDsmDiff', 'closeDsmDiff'),
    },
  ]);

  // Erstellen: Zeichnen bringt eigene Bedienelemente mit (CreateRibbon.vue,
  // DrawControls.vue); hier die übrigen Werkzeuge der Gruppe.
  const create = computed(() => [
    {
      id: 'map-layout',
      icon: 'map',
      label: t('Create map'),
      title: t('Create a printable map of this view (A4/A3, PDF); it opens as a tab'),
      pressed: Boolean(mapLayout.value?.dialog?.open),
      run: () => toggle('map-layout', mapLayout.value?.dialog?.open, 'openMapLayout', 'closeMapLayout'),
    },
  ]);

  const data = computed(() => [
    {
      id: 'export',
      icon: 'download',
      label: t('Export'),
      title: t('Download the assets of all flights in the map view, or GDAL/PDAL commands for the view only'),
      pressed: Boolean(assetExport.value?.open),
      run: () => toggle('export', assetExport.value?.open, 'openAssetExport', 'closeAssetExport'),
    },
    {
      id: 'import',
      icon: 'upload_file',
      label: t('Import'),
      title: t(
        'Import GeoJSON, KML, KMZ, GPX, COG (.tif) or COPC (.laz) — from this computer or online. Local files stay on this device.',
      ),
      pressed: false,
      // Derselbe Dateidialog wie im Bereich "Werkzeuge" (GeoImport.vue).
      run: () => document.getElementById('geo-import-button')?.click(),
    },
  ]);

  const share = computed(() => [
    {
      id: 'share-link',
      icon: 'link',
      label: t('Copy link'),
      title: t('Create a link to this view and copy it'),
      pressed: false,
      run: () => globe.act('share'),
    },
  ]);

  return { search, analysis, geoprocessing, create, data, share };
}
