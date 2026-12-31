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
  new Set([
    'coordinate-entry',
    'measure',
    'swipe',
    'stac-monitor',
    'profile',
    'dsm-diff',
    'map-layout',
    // Nach RustGIS (gisTools/): STAC-Suche, Raster-Darstellung, Gelände,
    // Veränderung & Statistik, Punktwolken.
    'stac-search',
    'contours',
    'hillshade',
    'slope-aspect',
    'zonal-stats',
    'point-series',
    'pc-dsm',
    'pc-stats',
    'pc-section',
    'pc-splat',
    'pc-wire',
    'pc-brep',
    'pc-tin',
    'raster-tin',
    'edit-tin',
    'vpc',
    // Simulationen (simulation/).
    'flood-sim',
    'rockslide-sim',
    // Raster + Zeit (dataCube/).
    'data-cube',
    // Selection und Edit Features (features/editController.js).
    'create-feature',
    'start-edit',
    'vertex-editor',
    'select-location',
    'select-attributes',
    // Attributtabelle (features/attributeController.js).
    'attribute-table',
    'add-field',
    'edit-field',
    'calculate-field',
    'field-statistics',
  ]),
);

/** Infotext eines Ribbon-Knopfs: Name, darunter die Beschreibung (kleine Gruppen zeigen nur Symbole). */
export const toolTip = ({ label, title }) => (title && title !== label ? `${label}\n${title}` : label);

/**
 * Such-Werkzeuge: Im Ribbon gewählt, bleibt das Contents Pane aktiv (kein
 * Wechsel ins Pane "Werkzeuge"); "Ort / Koordinaten" erscheint dann als Pop-up
 * unter dem Ribbon (CommandDockView.vue), "STAC - Item/Asset" als Register.
 */
export const STAY_IN_CONTENTS = Object.freeze(new Set(['stac-monitor', 'coordinate-entry']));

/**
 * Reihenfolge der Gruppen wie im Ribbon (Vorgabe von Lukas, 2026-12-27):
 * Projekt, Ansicht, (Projektion/Modell, Viewer), Daten mit den
 * STAC-Werkzeugen, Analyse, Selection, Create/Edit Features, Attributtabelle,
 * DEM-Raster Tools, DEM-PointCloud Tools, Simulationen, Karte generieren.
 */
export const TOOL_GROUPS = Object.freeze(['project', 'view', 'data', 'analysis', 'selection', 'createFeatures', 'attributes', 'heights', 'pointcloud', 'simulation', 'create']);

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
  const { probe, dsmDiff, profileTool, measure, swipe, assetExport, coordinateEntry, mapLayout, gisTools, features, viewHistory, project } = storeToRefs(display);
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

  // Werkzeuge nach RustGIS (gisTools/): offen = ihr Panel ist offen.
  const gisOpen = (id) => Boolean(gisTools.value?.[id]?.open);
  const gisTool = (id, icon, label, title) => ({
    id,
    icon,
    label,
    title,
    pressed: gisOpen(id),
    run: () => toggle(id, gisOpen(id), 'openGisTool', 'closeGisTool', id),
  });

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
    gisTool('data-cube', 'view_in_ar', '4D Data Cube xyzt', t('Surveys of several years as a data cube (x, y, z, time): animation, change, trend and volume from DSM rasters and aerial images, with report')),
  ]);

  const profileTool$ = () => ({
      id: 'profile',
      icon: 'show_chart',
      label: t('Elevation profile'),
      title: t('Draw a line and show the terrain and the DSMs of all years along it'),
      pressed: Boolean(profileTool.value?.dialog?.open),
      run: () => toggle('profile', profileTool.value?.dialog?.open, 'openProfileTool', 'closeProfileTool'),
  });
  const dsmDiffTool$ = () => ({
      id: 'dsm-diff',
      icon: 'difference',
      label: t('DSM difference'),
      title: t('DSM-1 minus DSM-2 of two flights (DoD), as a temporary layer and COG/TIFF'),
      pressed: Boolean(dsmDiff.value?.open),
      run: () => toggle('dsm-diff', dsmDiff.value?.open, 'openDsmDiff', 'closeDsmDiff'),
  });

  // DEM-Raster Tools: alles, was ein Höhenraster auswertet.
  // Reihenfolge (Vorgabe von Lukas): Hillshade, Neigung & Exposition, DSM-Differenz,
  // dann Höhenprofil, Höhenlinien, TIN, Punkt-Höhen-Zeitreihe, Zonenstatistik.
  const heights = computed(() => [
    gisTool('hillshade', 'landscape', t('Hillshade'), t('Shaded relief of a height raster (sun azimuth and altitude, multidirectional)')),
    gisTool('slope-aspect', 'elevation', t('Slope & aspect'), t('Slope in degrees or percent, or aspect, from a height raster')),
    dsmDiffTool$(),
    profileTool$(),
    gisTool('contours', 'waves', t('Contour lines'), t('Contour lines from a height raster in the map view or a drawn area')),
    gisTool('raster-tin', 'change_history', 'TIN', t('Triangulation of a DSM or DTM raster (Delaunay or Thiessen): all cells, important points (VIP) or Z tolerance; editable TIN and height raster')),
    gisTool('point-series', 'trending_down', t('Point height time series'), t('Height at a point in all flights, with trend (Sen) and significance – e.g. a sinking glacier')),
    gisTool('zonal-stats', 'query_stats', t('Zonal statistics'), t('Heights, area and volume of a raster inside a drawn area')),
  ]);

  // DEM-PointCloud Tools: rastern, TIN, 3D-Splatting, 3D-Kantenmodell, 3D-BRep, Statistik, Querprofil, virtuelle Punktwolke (VPC).
  const pointcloud = computed(() => [
    gisTool('pc-dsm', 'blur_on', t('Rasterize point cloud'), t('DSM, lowest/mean point or point density per cell from a COPC point cloud')),
    gisTool('pc-tin', 'change_history', 'TIN', t('Triangulation of a point cloud (Delaunay or Thiessen): all points, important points (VIP) or Z tolerance; editable TIN and height raster')),
    gisTool('pc-splat', 'grain', t('3D splatting'), t('Every point as a small, flat, oriented disc: a closed, textured surface in 3D without triangulation')),
    gisTool('pc-wire', 'deployed_code', t('3D edge model'), t('Wireframe of a point cloud: only the edges, as lines in 3D; hidden edges stay visible')),
    gisTool('pc-brep', 'diamond', t('3D BRep'), t('Object made of planar, closed polygons with common edges (boundary representation): areas, volume of the closed shell, export as CityJSON')),
    gisTool('pc-stats', 'scatter_plot', t('Point cloud statistics'), t('Points, density, heights and classes of a point cloud inside a drawn area')),
    gisTool('pc-section', 'ssid_chart', t('Cross-section'), t('Section through a point cloud along a line: terrain, vegetation and buildings from the side, coloured by class or height')),
    gisTool('vpc', 'stacks', t('Virtual point cloud'), t('All point clouds of the map view as one virtual point cloud (VPC) for QGIS and PDAL')),
  ]);

  // Simulationen: weitere Werkzeuge kommen hier dazu.
  const simulation = computed(() => [
    gisTool('flood-sim', 'flood', t('Flood'), t('Water from a source or from rain spreads over a height model: depth, velocity, intensity and arrival time')),
    gisTool('rockslide-sim', 'landslide', t('Rock avalanche'), t('Rock avalanche or glacier collapse on a height model: reach, thickness, velocity and deposit, with a 3D animation of mass, boulders and dust')),
  ]);

  // Selection und Edit Features: Kartenwerkzeuge schalten um, Befehle wirken sofort.
  const mapTool = (id, tool, icon, label, title, { disabled = false, pane = null } = {}) => ({
    id,
    icon,
    label,
    title,
    disabled,
    pressed: features.value?.tool === tool,
    run: () => {
      if (features.value?.tool === tool) {
        display.act('stopFeatureTool');
        return;
      }
      activateTool('feature-tool', () => display.act('setFeatureTool', tool), context);
      if (pane) revealToolPane(pane);
    },
  });
  const command = (id, action, icon, label, title, disabled) => ({ id, icon, label, title, disabled, pressed: false, run: () => display.act(action) });
  const paneTool = (id, icon, label, title) => ({ id, icon, label, title, pressed: false, run: () => revealToolPane(id) });

  const selection = computed(() => {
    const none = !features.value?.selected;
    const empty = !features.value?.selectable;
    return [
      mapTool('select-features', 'select', 'highlight_alt', t('Select Feature'), t('Drag a rectangle over the features or click one; Shift adds to the selection, Ctrl removes'), { disabled: empty }),
      command('deselect-features', 'deselectFeatures', 'deselect', t('Deselect'), t('Clear the selection in all layers'), none),
      paneTool('select-location', 'join_inner', t('Select by location'), t('Select features by their position relative to other features (intersect, touch, within, contain, distance)')),
      paneTool('select-attributes', 'filter_alt', t('Select by attribute'), t('Select features by the value of an attribute, their area or length')),
      command('select-all-features', 'selectAllFeatures', 'select_all', t('Select all'), t('Select all features of the visible vector layers (while editing: of the edited layer)'), empty),
      command('invert-selection', 'invertFeatureSelection', 'swap_horiz', t('Switch selection'), t('Selected features become unselected and the others selected'), empty),
      command('zoom-to-selection', 'zoomToSelectedFeatures', 'zoom_in_map', t('Zoom to selection'), t('Zoom to the selected features'), none),
    ];
  });

  // Create Features (Vorgabe von Lukas): ein neuer Layer mit gewählter Feature-Klasse und "Start Editing" für einen
  // vorhandenen Layer. Gezeichnet wird erst mit "Draw" (Edit Features).
  const createFeatures = computed(() => {
    const session = features.value?.session ?? null;
    return [
      {
        ...paneTool('create-feature', 'add', t('Create new Feature'), t('Create a new layer: choose its feature class (polygon, line or point); it is editable right away')),
        run: () => activateTool('create-feature', () => revealToolPane('create-feature'), context),
      },
      {
        id: 'start-edit',
        icon: 'edit_note',
        label: t('Start Editing'),
        title: session ? t('Editing "{name}": click to finish', { name: session.name }) : t('Make an existing layer of the Contents pane editable'),
        pressed: Boolean(session),
        run: () => (session ? display.act('stopFeatureEdit', true) : activateTool('start-edit', () => revealToolPane('start-edit'), context)),
      },
      // Eine Gruppe "Create/Edit Features": danach die Werkzeuge zum Editieren.
      ...edit.value,
      // TINs aus dem Contents Pane (Vorgabe von Lukas, 2026-12-30).
      gisTool('edit-tin', 'tune', t('Edit TIN'), t('Change a TIN with points, breaklines (hard or soft) and polygons: water surface, erase, clip')),
    ];
  });

  const projectTools = computed(() => {
    const busy = Boolean(project.value?.busy);
    return [
      command('open-project', 'openProject', 'folder_open', t('Open project'), t('Open a Tell’s Auge project file (.tellsauge) and restore everything in it'), busy),
      command('save-project', 'saveProject', 'save_as', t('Save project as'), t('Save all layers (temporary ones and local files too), settings and the view in one file (.tellsauge)'), busy),
      // Der Link zur Ansicht gehört zum Projekt (Vorgabe von Lukas, 2026-12-27).
      {
        id: 'share-link',
        icon: 'link',
        label: t('Copy link'),
        title: t('Create a link to this view and copy it'),
        pressed: false,
        run: () => globe.act('share'),
      },
      command('close-project', 'closeProject', 'logout', t('Close project'), t('Close Tell’s Auge; asks first whether the project should be saved'), busy),
    ];
  });

  const view = computed(() => [
    command('view-previous', 'previousView', 'arrow_back', t('Previous view'), t('Back to the place the map showed before'), !viewHistory.value?.canBack),
    command('view-next', 'nextView', 'arrow_forward', t('Next view'), t('Forward again after "Previous view"'), !viewHistory.value?.canForward),
    command('view-last-asset', 'zoomToLastAsset', 'history', t('Last asset'), t('Back to the asset or layer last zoomed to'), !viewHistory.value?.hasAsset),
    command('view-switzerland', 'zoomToSwitzerland', 'flag', t('Zoom to Switzerland'), t('Show the whole of Switzerland'), false),
    { ...command('view-places', 'togglePlaces', 'bookmark', t('Bookmarks'), t('Create bookmarks of the current view and zoom to them'), false), pressed: Boolean(viewHistory.value?.placesOpen) },
    // Ein Werkzeug für Ortssuche und Koordinaten (Vorgabe von Lukas, 2026-12-27).
    {
      id: 'coordinate-entry',
      icon: 'search',
      label: t('Place / coordinates'),
      title: t('Search a place, choose whole Switzerland, regions, cities or glaciers, or enter coordinates (WGS 84, LV95 or LV03)'),
      pressed: Boolean(coordinateEntry.value?.open),
      run: () => toggle('coordinate-entry', coordinateEntry.value?.open, 'toggleCoordinateEntry'),
    },
  ]);

  const edit = computed(() => {
    const session = features.value?.session ?? null;
    const none = !session?.selected;
    const first = (title) => (session ? title : t('First create a layer with "Create new Feature" or choose one with "Start Editing"'));
    return [
      mapTool('draw-feature', 'create', 'edit', t('Draw'), first(t('Draw new features in the layer being edited')), { disabled: !session, pane: 'start-edit' }),
      mapTool('edit-vertices', 'vertices', 'polyline', t('Edit Feature'), first(t('Show the vertices of the selected feature; move, add or remove them')), { disabled: !session?.count }),
      {
        id: 'vertex-editor',
        icon: 'format_list_numbered',
        label: t('Vertex Editor'),
        title: first(t('List of the vertex coordinates of the selected feature; type new values for single vertices')),
        disabled: !session?.count,
        pressed: false,
        run: () => {
          activateTool('feature-tool', () => display.act('openVertexEditor'), context);
          revealToolPane('vertex-editor');
        },
      },
      mapTool('move-features', 'move', 'open_with', t('Move'), first(t('Drag the selected features to another position')), { disabled: !session?.count }),
      mapTool('reshape-feature', 'reshape', 'gesture', t('Reshape'), first(t('Draw a line over the edge: it replaces that part of the outline or line')), { disabled: !session?.shapeable }),
      mapTool('cut-hole', 'hole', 'donut_large', t('Cut Hole'), first(t('Draw a hole into a polygon')), { disabled: !session?.polygons }),
      mapTool('split-feature', 'split', 'content_cut', t('Split'), first(t('Draw a line across a polygon or line: it is split there')), { disabled: !session?.shapeable }),
      command('merge-features', 'mergeFeatures', 'merge', t('Merge'), first(t('Join the selected features of the same kind into one')), !session?.mergeable),
      command('duplicate-features', 'duplicateFeatures', 'content_copy', t('Duplicate'), first(t('Copy the selected features')), none),
      command('delete-features', 'deleteFeatures', 'delete', t('Delete'), first(t('Delete the selected features (Delete key)')), none),
      command('undo-edit', 'undoFeatureEdit', 'undo', t('Undo'), first(t('Undo the last change (Ctrl+Z)')), !session?.canUndo),
      command('redo-edit', 'redoFeatureEdit', 'redo', t('Redo'), first(t('Redo the change (Ctrl+Y)')), !session?.canRedo),
    ];
  });

  // Attributtabelle: Tabelle öffnen, dann die Felder in der Reihenfolge der Arbeit.
  const attributes = computed(() => [
    paneTool('attribute-table', 'table_view', t('Open Attribute Table'), t('Choose a layer: its table opens as a tab next to the map viewer')),
    paneTool('add-field', 'playlist_add', t('Add Field'), t('Add a column: text, short / long integer, float, double, numeric, date or yes / no')),
    paneTool('edit-field', 'edit_attributes', t('Edit Field'), t('Rename a field, change its type or delete it')),
    paneTool('calculate-field', 'calculate', t('Calculate Field'), t('Fill a field with a calculation, e.g. area, length, coordinates or from other fields')),
    paneTool('field-statistics', 'bar_chart', t('Statistics'), t('Sum, mean, minimum, maximum and distribution of a field, also by groups')),
    command('visualize-statistics', 'openAttributeChart', 'insert_chart', t('Visualize Statistics'), t('Chart of the chosen fields: histogram, bars, box plot or scatter plot'), false),
  ]);

  // Karte generieren.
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

  // Daten (rechts neben "Viewer"), in dieser Reihenfolge (Vorgabe von Lukas, 2026-12-28).
  const data = computed(() => [
    {
      id: 'import',
      icon: 'note_add',
      label: t('Add Data'),
      title: t(
        'Import GeoJSON, KML, KMZ, GPX, GeoTIFF (COG or plain, also with a world file) or COPC (.laz) — from this computer or online. Local files stay on this device.',
      ),
      pressed: false,
      // Derselbe Dateidialog wie im Bereich "Werkzeuge" (GeoImport.vue).
      run: () => document.getElementById('geo-import-button')?.click(),
    },
    // STAC: Suche in allen Katalogen und der Monitor.
    gisTool(
      'stac-search',
      'travel_explore',
      t('STAC search'),
      t('Search STAC catalogues worldwide (swisstopo, Planetary Computer, Earth Search …) in the map view and add COG/COPC as layers'),
    ),
    {
      id: 'stac-monitor',
      icon: 'monitoring',
      label: t('STAC GLAMOS/RM'),
      title: t('Items and assets of the STAC collection ch.swisstopo.spezialbefliegungen (PROD)'),
      pressed: stacActive.value,
      // Aktiv: zurück zur Karte (openStacMonitor schaltet um).
      run: () => toggle('stac-monitor', stacActive.value, 'openStacMonitor'),
    },
    {
      id: 'export',
      icon: 'download',
      label: t('Export'),
      title: t('Export the layers of the contents pane: coordinate system, extent, format, only selected features'),
      pressed: Boolean(assetExport.value?.open),
      run: () => toggle('export', assetExport.value?.open, 'openAssetExport', 'closeAssetExport'),
    },
  ]);

  return { project: projectTools, view, analysis, heights, pointcloud, simulation, selection, createFeatures, attributes, create, data };
}
