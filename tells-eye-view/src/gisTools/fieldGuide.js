import { msg, t } from '../i18n/index.js';

/**
 * @file Gleicher Aufbau für alle Werkzeuge: Reihenfolge und Abschnitte der
 * Einstellungen und zu jeder eine Erklärung, die beim Überfahren mit der Maus
 * erscheint. Das Formular (ui/views/panels/ToolFormPanel.vue) wendet beides an;
 * ein Werkzeug muss dafür nichts tun. Eine eigene Erklärung (`title` im Feld)
 * geht vor.
 * @module gisTools/fieldGuide
 */

/** Erklärung je Einstellung: "Werkzeug|Feld" oder "Familie|Feld" vor "Feld". */
export const FIELD_HELP = Object.freeze({
  'raster-calc|unit': msg('Shown in the legend and written into the export, e.g. m or %. It changes no values.'),
  'raster-calc|colors': msg('Colours of the result. For changes, the red and blue range has its middle at 0.'),
  'viewshed|radius': msg('Only this far around the points is calculated. A larger distance takes longer.'),
  'flow|accumulation': msg('Raster with the area that drains through each cell, for own thresholds or maps.'),
  'pc-ground|cell': msg('Cell size of the terrain model. "Automatic" follows the point density.'),
  'change-areas|smooth': msg('Removes speckle: a cell only counts when most of its neighbours changed as well.'),
  'm3c2|cloudB': msg('The later point cloud. Positive distances mean that the surface lies further outside (gain) in it.'),
  'm3c2|vertical': msg('Gives height differences like a DSM difference. Perpendicular is right for steep faces and overhangs.'),
  'mass-balance|densityError': msg('Enters the ± of the mass balance. Huss (2013) recommends 60 kg/m³.'),
  'mass-balance|outliers': msg('Errors of the surface model (e.g. in shade or on fresh snow) would otherwise distort the mean of a band.'),
  'mass-balance|bias': msg('The median difference outside the glacier is no melting but an offset between the two models.'),
  'event-report|author': msg('Printed in the head of the dossier. Leave empty to omit it.'),
  inputLayer: msg('Vector layer from the Contents Pane. If objects are selected, only these are used.'),
  'clip|layerA': msg('Layer whose objects are cut. If objects are selected, only these are used.'),
  'clip|layerB': msg('Polygons that cut like a cookie cutter; their attributes are not taken over.'),
  'clip|keep': msg('Inside: what lies in the polygons. Outside: everything but that.'),
  'overlay|layerA': msg('First layer. Its attributes keep their names.'),
  'overlay|layerB': msg('Second layer. Attributes with the same name get the ending _2.'),
  'overlay|operation': msg('Which parts remain: only the common ones, all of them, or those without the second layer.'),
  'dissolve|split': msg('Otherwise all parts with the same value form one multipart feature.'),
  'dsm-diff|aId': msg('First height model. The second one is subtracted from it, so usually the newer state.'),
  'dsm-diff|bId': msg('Second height model, usually the older state.'),
  'measure|mode': msg('Line: distance along the vertices. Polygon: area and perimeter.'),
  layers: msg('Layers and images on this side of the dividing line.'),
  image: msg('One image for this side of the line, in addition to the layers chosen above.'),
  'profile|name': msg('Name of the profile, its tab and its file.'),
  'profile|line': msg('Line along which the heights are read. Its vertices can be moved afterwards.'),
  'profile|sources': msg('Height rasters whose curves the profile shows.'),
  'map-layout|title': msg('Title printed above the map.'),
  paper: msg('Paper size of the layout and the PDF.'),
  orientation: msg('Upright or landscape format.'),
  'map-layout|scale': msg('1:10,000 means: 1 cm on paper is 100 m in reality.'),
  source: msg('Height raster to calculate with. Listed is what lies in the map view: visible layers, results, imports and special flights.'),
  'zonal-stats|source': msg('Raster whose values are evaluated inside the zone: height model, DSM-DIFF, slope or another result.'),
  cloud: msg('Point cloud to calculate with. Listed is what lies in the map view: imports first, then the special flights, nearest and newest first.'),
  maskId: msg('Strict clip: only the differences inside this polygon are kept. You can draw it here or choose one from the Contents Pane.'),
  area: msg('Only data inside this area is calculated: the whole input, the map view or a polygon. A polygon is a strict clip; you can draw it here or choose one from the Contents Pane.'),
  'zonal-stats|area': msg('Polygon inside which the values are evaluated. Draw it here or choose one from the Contents Pane.'),
  classes: msg('Which points of the point cloud count. Terrain only: without trees and houses. All: the surface as seen from the air.'),
  name: msg('Name of the result in the Contents Pane. Empty = the suggested name.'),
  transparency: msg('0 % = opaque, 95 % = almost invisible. Can be changed later in the Contents Pane.'),
  'points:classList': msg('Own selection by LAS class number, separated by commas; replaces the choice above. 2 = ground, 6 = building, 9 = water.'),
  'points:zMin': msg('Points below this height (m) are ignored, e.g. false points under the ground.'),
  'points:zMax': msg('Points above this height (m) are ignored, e.g. birds, clouds or cables.'),
  'points:maxPoints': msg('Protects the memory of the browser. If there are more points in the area, a coarser level of the point cloud is read.'),
  resolution: msg('Edge length of a cell in metres. Smaller = more detail and longer calculation; finer than the input brings nothing.'),
  ownResolution: msg('Any cell size instead of the choice above.'),
  cellSize: msg('Edge length of a cell for the statistics. Empty = as in the input.'),
  zFactor: msg('Heights times this factor. 1 = true to scale, 2 = twice as steep; 0.3048 converts feet to metres.'),
  'env:extent': msg('Limits the calculation to this rectangle instead of the area chosen above.'),
  'env:epsg': msg('Coordinate system in which distances, areas and cells are calculated. It must be projected and in metres, e.g. 2056 for LV95.'),
  'env:resampling': msg('How a value between the input cells is formed. Bilinear: smooth, for heights. Nearest neighbour: original values, for classes.'),
  'env:snap': msg('Aligns the cells of the result with this raster, so that the cells of several rasters lie exactly on each other.'),
  'env:validMin': msg('Input values below this count as NoData, e.g. to remove false zeros.'),
  'env:validMax': msg('Input values above this count as NoData.'),
  interval: msg('Height difference between two contour lines. Automatic: matched to the relief of the area.'),
  'more:customInterval': msg('Any interval instead of the choice above.'),
  'more:base': msg('Height from which the contour lines are counted. 0 = round heights above sea level.'),
  'more:indexEvery': msg('Index contours are drawn thicker and carry the height label. 5 = every fifth line.'),
  'more:levelMin': msg('No contour lines below this height.'),
  'more:levelMax': msg('No contour lines above this height.'),
  'more:minLength': msg('Removes tiny closed lines around single cells.'),
  'more:tolerance': msg('Leaves out vertices while the line stays within this distance: smoother lines, smaller files. 0 = no simplification.'),
  multi: msg('Light from four directions instead of one: slopes in the shade also show their shape.'),
  azimuth: msg('Compass direction the light comes from. 315° = north-west, usual on maps.'),
  altitude: msg('Angle of the light above the horizon. Low = long shadows, stronger relief; 45° is usual.'),
  mode: msg('What each cell of the result shows: slope in degrees or percent, or the direction the slope faces.'),
  algorithm: msg('Formula for the slope of a cell from its neighbours. Horn is the standard in ArcGIS and GDAL.'),
  edges: msg('On: also cells with missing neighbours get a value. Off: they stay empty.'),
  rangeMin: msg('Value at which the colours begin. Changes only the display, not the values.'),
  rangeMax: msg('Value at which the colours end. Changes only the display, not the values.'),
  referenceMode: msg('What the heights are compared with: a fixed height or a second raster.'),
  referenceId: msg('Second raster that is subtracted, e.g. an older height model.'),
  reference: msg('The volume is calculated between the raster and this horizontal height.'),
  diffMap: msg('Shows the height changes as colours in the map of the report.'),
  diffLayer: msg('Also puts the calculated difference into the map as a layer.'),
  lod: msg('Height changes smaller than this are noise and count as 0. Rule of thumb: the accuracy of the two height models together.'),
  offset: msg('Constant value in metres added to every difference.'),
  maxChange: msg('Larger changes count as errors and become empty cells.'),
  clip: msg('On: only the part in the map view is calculated. Off: the whole overlap of the two rasters.'),
  // Data Cube (dataCube/cubeTool.js).
  assets: msg('Surveys that become the time steps of the cube. Listed is what the active layers of the Contents Pane have in the map view, also only partly. Ticked beforehand is what covers the centre of the map.'),
  allAssets: msg('Shows all surveys of the area without switching their layers on.'),
  z: msg('The value whose change is measured. Height: melt, growth, volume. Image values: brightness (snow and ice), share of green (vegetation), blue/red ratio (ice, water), NDVI and NDWI with near infrared. Aerial images are not radiometrically calibrated: their values are indications, not measurements.'),
  merge: msg('Day: every survey date is one time step. Year: all surveys of a year together, e.g. when one flight covers only a part.'),
  stable: msg('Place where nothing changes, e.g. rock or a road beside the glacier. From it follow the offset between the surveys and the real accuracy of the change and of the flow velocity. Without it an assumed accuracy applies and the uncertainty is much larger. Choose flat to moderately steep ground without snow and forest.'),
  align: msg('Removes the offset measured in the stable area. Position and height: also corrects a horizontal shift (Nuth & Kääb 2011); needs slopes facing different directions.'),
  sigma: msg('How exact one height model is. From two of them follows the level of detection: smaller changes count as noise. Better: choose a stable area, then it is measured.'),
  results: msg('What becomes a layer in the Contents Pane. Every layer needs memory; all statistics are in the report anyway.'),
  common: msg('On: all time steps refer to the same cells, so the values are comparable. Off: every period uses what it has.'),
  correlation: msg('Distance over which errors of a height model are alike. Larger = more cautious uncertainty of means and volumes; 100–500 m is usual.'),
  flowOn: msg('Measures how far the surface moved between two surveys, e.g. the flow of a glacier, a rock glacier or a landslide.'),
  flowSource: msg('Aerial images: best with crevasses, debris and little snow; also black and white. Height models: independent of light and shadow, but coarser.'),
  flowSpeed: msg('Faster movement is not found. A larger value takes longer and gives more false matches. Aletsch glacier: up to about 200 m/year, rock glaciers: a few metres.'),
  flowWindow: msg('Edge length of the piece of surface that is found again. Small = more detail, but uncertain; large = reliable, but smoothed. The pixel size follows from it.'),
  flowSpacing: msg('The result is a raster with this cell size. Closer than about half the search pattern brings hardly any new information.'),
  flowSigma: msg('How exactly one survey lies in position. Applies without a stable area; then an offset between two surveys looks like movement.'),
  flowLayers: msg('What becomes a layer in the Contents Pane. The speed of every period is also in the report, the cube and the NetCDF export.'),
  flowCorr: msg('Similarity from which a place can count as found again; its neighbours must confirm the movement as well. Below 0.2 chance matches appear. Higher = fewer, but more reliable values.'),
  'data-cube|threshold': msg('Gives the area with at least this value for every time step, e.g. brightness from 0.6 = snow and bright ice.'),
  band: msg('Height change per elevation band of the first time step, usual for glaciers.'),
  mass: msg('Converts the volume with 850 ± 60 kg/m³ to ice mass (Huss 2013). Only for whole glaciers and periods of at least 5 years.'),
  'data-cube|from': msg('Older surveys are left out.'),
  'data-cube|to': msg('Newer surveys are left out.'),
  'data-cube|resolution': msg('Edge length of a cell. Automatic: the finest size that is calculated quickly for this area; it is shown. Finer than the input brings nothing.'),
  'data-cube|frame': msg('Shows this time step in the Map-Viewer.'),
  show: msg('Content of the time slice in the map: the change since the first time step, the value itself or the aerial image. Flow speed: always for the period between two surveys.'),
  'data-cube|speed': msg('How fast the time steps follow each other.'),
  imports: msg('Adds your own height rasters at this point to the time series.'),
  group: msg('Limits the time series to glacier flights (GLAMOS) or event flights (Rapid Mapping).'),
  'pc-dsm|reading': msg('All: every point counts, so that highest, lowest and mean are exact. Thinned: only as many levels of the point cloud as the cell size needs; much faster, but single peaks can be missing.'),
  'point-series|from': msg('Older flights are left out.'),
  'point-series|to': msg('Newer flights are left out.'),
  alpha: msg('A trend counts as proven if it would arise by chance with at most this probability.'),
  statistic: msg('What each cell stores: the highest point (surface model), the lowest, the mean or the number of points per m².'),
  fill: msg('Fills small gaps from the neighbouring cells. Larger gaps stay empty.'),
  line: msg('Line along which the point cloud is cut. Draw it or choose one from the Contents Pane.'),
  width: msg('All points within this width across the line appear in the section. Narrow = clear, wide = more points.'),
  ownWidth: msg('Any width instead of the choice above.'),
  method: msg('Delaunay: triangles between the points, for a surface. Thiessen: each point gets the area that lies nearest to it.'),
  select: msg('Which points become corners of the triangles: all, only the important ones, or as many as the tolerance needs.'),
  tolerance: msg('Largest height difference allowed between the simplified surface and the points.'),
  'vip:degree': msg('Shape fitted through the neighbours to judge how much a point stands out.'),
  layer: msg('Puts the result into the map as a layer that can be edited and styled.'),
  raster: msg('Also calculates a raster from the triangles, e.g. for contour lines, slope or export as GeoTIFF.'),
  rasterRes: msg('Cell size of the additional height raster.'),
  maxSlope: msg('Leaves out steeper triangles, e.g. house walls and the vertical sides of trees.'),
  spike: msg('Compared with the median height of the neighbours. Removes single points that stick out.'),
  ownSpacing: msg('Any point spacing instead of the choice above.'),
  rule: msg('Which point of a square stays when thinning: the one next to the centre (even spacing), the highest (roofs, tree tops) or the lowest (closest to the ground).'),
  tin: msg('TIN of this session that is changed. The original can be restored with Undo.'),
  extend: msg('On: new points outside the border enlarge the TIN. Off: they are ignored.'),
  step: msg('Adds nodes along the line at this distance, so that it follows the terrain better.'),
  'add:source': msg('Vector layer whose features improve the TIN, e.g. measured points, break lines or water areas.'),
  'add:onlySelected': msg('On: only the features selected in the map count.'),
  'add:kind': msg('What the features do in the TIN, e.g. set the height, cut out or replace.'),
  'add:height': msg('Where the height of the features comes from: their geometry, an attribute, a fixed value or the surface itself.'),
  'add:value': msg('Height or offset in metres for these features.'),
  'add:fallback': msg('Used for features whose own height is missing.'),
  'add:type': msg('Hard: sharp break of the slope (bank, road edge, wall). Soft: line without a break.'),
  'add:tag': msg('Whole number that marks the triangles in these polygons, e.g. for colouring.'),
  'vpc|name': msg('Name of the VPC file. It only lists the point clouds and opens in QGIS as one layer.'),
  'vpc|clouds': msg('Ticked point clouds belong to the virtual point cloud.'),
  'flood-sim|source': msg('Height model on which the water flows. A surface model contains houses and trees, a terrain model does not.'),
  'flood-sim|area': msg('The water starts, flows and ends inside this polygon. Choose it large enough for the whole flood area.'),
  water: msg('Inflow: a river or dam breach at one or more places. Rain: falls evenly on the whole area.'),
  gaugeFlow: msg('Takes over the discharge measured now at a FOEN station.'),
  gaugeRain: msg('Takes over the rain measured now at a station.'),
  boost: msg('Scales the measured values, e.g. 10 for ten times as much water as now.'),
  flow: msg('Water per second at the source. 1000 l/s = 1 m³/s.'),
  inflowMinutes: msg('How long water flows in.'),
  inflowShape: msg('How the discharge changes over time: constant, rising and falling (flood wave) or own values.'),
  inflowPoints: msg('Own course as pairs of minute and percent of the discharge above.'),
  inflowPeak: msg('When the flood wave is highest, in percent of its duration.'),
  rain: msg('Millimetres per hour. 30 mm/h is a strong thunderstorm.'),
  rainMinutes: msg('How long it rains.'),
  rainShape: msg('How the rain changes over time: constant, rising and falling or own values.'),
  rainPoints: msg('Own course as pairs of minute and percent of the intensity above.'),
  rainPeak: msg('When the rain is strongest, in percent of its duration.'),
  runoff: msg('The rest seeps away or stays on plants.'),
  'flood-sim|duration': msg('Length of the simulated course. Longer than the inflow or the rain, so that the water can run off.'),
  surface: msg('Rough surfaces (forest) slow the water down, smooth ones (asphalt) let it flow faster.'),
  strickler: msg('Strickler value: large = smooth and fast, small = rough and slow. Forest about 10, grass 25, concrete 60.'),
  infiltration: msg('Water that seeps away in every cell per hour. 0 = nothing (unfavourable case).'),
  edge: msg('Open: the water runs out at the edge of the polygon. Closed: it dams up there.'),
  culvertWidth: msg('Width for the next culvert or bridge that you set in the map.'),
  'flood-sim|threshold': msg('Shallower water does not count as flooded in the figures and in the map.'),
  frames: msg('Number of stored images of the course. More = smoother playback, more memory.'),
  engine: msg('The graphics card calculates many times faster; the processor serves as a comparison or if there is no suitable card.'),
  frame: msg('Move the slider to see the state at this time.'),
  time: msg('Move the slider to see the state at this time.'),
  speed: msg('1× shows the course as fast as in reality.'),
  'rockslide-sim|source': msg('Height model on which the mass slides. Best the state before the event.'),
  release: msg('Polygon from which the mass breaks away. Draw it or choose one from the Contents Pane.'),
  perimeter: msg('The mass is calculated only inside this polygon. Without a polygon, the tool chooses the area itself.'),
  thickness: msg('Average thickness of the mass in the release area. Area times thickness gives the volume.'),
  volume: msg('Volume that breaks away. Changing it adjusts the thickness.'),
  mass: msg('Sets friction and loosening to typical values, e.g. for rock or ice.'),
  mu: msg('Friction that brakes also at low speed. It determines how far the mass gets.'),
  xi: msg('Friction that grows with speed. It determines how fast the mass gets.'),
  bulking: msg('Broken rock takes up more space than solid rock: increase in volume in percent.'),
  'rockslide-sim|duration': msg('The calculation ends at the latest after this simulated time.'),
  'interval@slide': msg('Simulated time between two stored images. Smaller = smoother playback, more memory.'),
  'rockslide-sim|threshold': msg('Thinner deposits do not count as reached in the figures and in the map.'),
  'style:color': msg('Colour of the lines on the globe and in the 2D map.'),
  'style:colors': msg('How the model is coloured. Can be changed later under Symbology.'),
  keyword: msg('Filters providers and collections by a word, e.g. "forest" or "Sentinel".'),
  theme: msg('Shows only collections on this theme.'),
  format: msg('Shows only data in this format, e.g. rasters or point clouds.'),
  provider: msg('Organisation whose STAC catalogue is searched.'),
  collection: msg('Data set of the provider. Each one contains images or tiles of the same kind.'),
  period: msg('Limits the search to recordings from this time.'),
  year: msg('Year of the recording.'),
  customUrl: msg('Web address of a STAC catalogue of your own choice.'),
  'stac-search|cloud': msg('Leaves out images with more clouds than this.'),
  assetKey: msg('File of the item that is put into the map with "As layer".'),
  'stac-search|area': msg('Only data that touch this area are found.'),
  from: msg('First day of the period.'),
  to: msg('Last day of the period.'),
  'attribute|layer': msg('Vector layer this tool works with.'),
  'attribute|name': msg('Name of the field in the attribute table.'),
  type: msg('Kind of values the field stores, e.g. text, whole numbers or a date.'),
  length: msg('A text may have at most this many characters.'),
  precision: msg('Number of digits before and after the decimal point together.'),
  scale: msg('Number of digits after the decimal point.'),
  value: msg('Is written into the new field of every feature. Empty = no value.'),
  field: msg('Field of the attribute table this tool works with.'),
  selected: msg('On: only the selected features change, the others keep their value.'),
  template: msg('Finished formulas, e.g. area or length. They are written into the field below and can be changed there.'),
  expression: msg('Formula that is calculated for every feature.'),
  insert: msg('Inserts a field name into the formula.'),
  function: msg('Inserts a function into the formula.'),
  'field-statistics|group': msg('Calculates the figures separately for every value of this field.'),
  'select|mode': msg('New selection, or add to, remove from or narrow the present selection.'),
  target: msg('Layers whose features are selected.'),
  relation: msg('How the features must lie to each other, e.g. intersect, contain or within a distance.'),
  distance: msg('Features within this distance are selected.'),
  'select|tolerance': msg('Small gaps and overlaps up to this distance count as touching.'),
  'select|source': msg('Layer whose features are compared with.'),
  operator: msg('How the value of the field is compared, e.g. equal, greater or contains.'),
  'select|value': msg('Value the field is compared with.'),
  choice: msg('Values that occur in this field. A choice is taken over above.'),
  geometry: msg('What the new layer stores: points, lines or polygons.'),
  'layer|name': msg('Name of the layer in the Contents Pane.'),
  shape: msg('Shape you draw in the map with the mouse.'),
  snapping: msg('The mouse catches vertices and edges nearby, so that features fit together exactly.'),
  attr: msg('Value of this field for the selected features.'),
});

/** Werkzeuge mit gemeinsamen Erklärungen, die von den allgemeinen abweichen. */
const FAMILIES = Object.freeze({
  'attribute-table': 'attribute',
  'add-field': 'attribute',
  'edit-field': 'attribute',
  'calculate-field': 'attribute',
  'field-statistics': 'attribute',
  'select-location': 'select',
  'select-attributes': 'select',
  'create-feature': 'layer',
  'start-edit': 'attribute',
});
const ALIASES = Object.freeze({ 'rockslide-sim|interval': 'interval@slide', layerName: 'layer|name', 'contours|tolerance': 'more:tolerance' });

/** Erklärung eines Felds, oder ''. */
export function helpOf(toolId, { id, title }) {
  if (title) return title;
  const part = id.startsWith('add:') ? `add:${id.split(':').length > 2 ? id.split(':').at(-1) : 'source'}` : id.startsWith('flow:') ? 'flow' : id.startsWith('attr:') ? 'attr' : id;
  for (const key of [`${toolId}|${part}`, `${FAMILIES[toolId]}|${part}`, part]) {
    const text = FIELD_HELP[ALIASES[key] ?? key];
    if (text) return t(text);
  }
  return '';
}

/** Abschnitte in dieser Folge; `extra` trägt eigene Überschriften (TIN verbessern). */
const SECTIONS = Object.freeze({ playback: msg('Playback'), input: msg('Input'), settings: msg('Settings'), extra: '', display: msg('Display'), result: msg('Result'), advanced: msg('Advanced settings') });
const ORDER = Object.keys(SECTIONS);
/** Eingang zuerst, dann Gebiet und Klassen: in jedem Werkzeug gleich. */
const INPUTS = ['assets', 'allAssets', 'input', 'aId', 'bId', 'diffId', 'A', 'B', 'C', 'D', 'inputLayer', 'layerA', 'layerB', 'source', 'first', 'second', 'cloud', 'cloudB', 'observers', 'outlets', 'tin', 'line', 'release', 'area', 'maskId', 'clip', 'perimeter', 'classes', 'sources'];
const RESULTS = ['pointLayer', 'layer', 'raster', 'diffMap', 'diffLayer', 'name', 'transparency'];
/** Werkzeuge mit eigener, durchgehender Reihenfolge (Suche, Dateiliste). */
const PLAIN = new Set(['stac-search', 'vpc']);

/**
 * Felder eines Werkzeugs ordnen, in Abschnitte teilen (`heading` am ersten
 * Feld) und erklären (`title`). Ohne `sections` bleibt die Reihenfolge.
 * @param {string} toolId
 * @param {object[]} fields
 * @param {{sections?: boolean}} [options]
 */
export function arrangeFields(toolId, fields, { sections = false } = {}) {
  const explained = fields.map((field) => ({ ...field, title: helpOf(toolId, field) }));
  if (!sections || PLAIN.has(toolId)) return explained;
  // Erweiterte Felder zwischen den übrigen gehören zu ihrem Nachbarn (VIP, Verlauf).
  const last = explained.findLastIndex((field) => !field.advanced && !RESULTS.includes(field.id));
  let extra = false;
  const sorted = explained.map((field, i) => {
    const { id } = field;
    const result = RESULTS.indexOf(id);
    const input = INPUTS.indexOf(id);
    extra = result < 0 && (extra ? !field.advanced || i < last : Boolean(field.heading));
    let section = 'settings';
    if (['frame', 'show', 'time', 'speed', 'dust'].includes(id)) section = 'playback';
    else if (input >= 0) section = 'input';
    else if (result >= 0) section = 'result';
    else if (extra) section = 'extra';
    else if (id.startsWith('style:') || id === 'rangeMin' || id === 'rangeMax') section = 'display';
    else if (field.advanced && i > last) section = 'advanced';
    const { heading, ...rest } = field;
    return { field: section === 'extra' ? field : rest, section, rank: ORDER.indexOf(section) * 100 + (section === 'input' ? input : section === 'result' ? result : 0) };
  });
  // Stabil sortiert: Innerhalb eines Abschnitts bleibt die Folge des Werkzeugs.
  sorted.sort((a, b) => a.rank - b.rank);
  const several = new Set(sorted.map(({ section }) => section)).size > 1;
  return sorted.map(({ field, section }, i) => (several && section !== 'extra' && sorted[i - 1]?.section !== section ? { ...field, heading: t(SECTIONS[section]), sectionKey: section } : field));
}
