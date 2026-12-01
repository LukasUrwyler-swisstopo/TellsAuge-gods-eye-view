import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPECIAL_FLIGHT_LAYERS,
  assetProduct,
  bboxIntersects,
  chooseCogLevel,
  describeSpecialFlight,
  flightArea,
  flightFootprint,
  flightsInYear,
  footprintIntersects,
  flightsOf,
  layerForAsset,
  paddedFlightBbox,
  selectFlightYear,
} from './model.js';

const item = (id, datetime, assets) => ({
  id,
  bbox: [8.35, 46.57, 8.36, 46.58],
  properties: { datetime },
  assets: Object.fromEntries(
    assets.map((suffix) => [`${id}-${suffix}`, { href: `https://x/${id}-${suffix}` }]),
  ),
});
const layer = (id) => SPECIAL_FLIGHT_LAYERS.find((entry) => entry.id === id);

test('GLAMOS-Item: Hillshade, Punktwolke und Mosaik werden erkannt', () => {
  const entry = describeSpecialFlight(
    item('kry-2015-08-05t09230000', '2015-08-05T09:23:00Z', [
      'dsm-hillshade.tif',
      'dsm-raster.tif',
      'nrgb-16bit.tif',
      'pointcloud.copc.laz',
      'rgb-mosaic.tif',
    ]),
  );
  assert.equal(entry.group, 'kry');
  assert.equal(entry.time, Date.UTC(2015, 7, 5, 9, 23));
  assert.ok(entry.hillshade.endsWith('-dsm-hillshade.tif'));
  assert.ok(entry.pointcloud.endsWith('-pointcloud.copc.laz'));
  assert.ok(entry.dop.endsWith('-rgb-mosaic.tif'));
});

test('16-Bit-DOP der ADS-Streifen: keine Ebene; DOP heisst DOP-8BIT', () => {
  // Ein Item mit nur dem 16-Bit-DOP hat nichts Darstellbares.
  assert.equal(
    describeSpecialFlight(item('kry-2015-08-05t11210001', '2015-08-05T11:21:00Z', ['nrgb-16bit.tif'])),
    null,
  );
  assert.equal(assetProduct('kry-2015-08-05t11210001-nrgb-16bit.tif'), null);
  assert.equal(layerForAsset('kry-2015-08-05t11210001', 'kry-2015-08-05t11210001-nrgb-16bit.tif'), null);
  const both = describeSpecialFlight(
    item('kry-2026-08-19t10195100', '2026-08-19T10:19:51Z', ['nrgb-16bit.tif', 'rgbn-mosaic.tif']),
  );
  assert.ok(both.dop.endsWith('-rgbn-mosaic.tif'));
  assert.equal('dop16' in both, false);
  assert.equal(layer('ch-glamos-dop').panelName, 'DOP-8BIT');
  assert.equal(layer('ch-rm-dop').panelName, 'DOP-8BIT');
  assert.equal(layer('ch-glamos-dop16'), undefined);
  assert.equal(SPECIAL_FLIGHT_LAYERS.some((entry) => /16/.test(entry.panelName)), false);
});

test('Rapid Mapping: DOP und Quick-DOP sind getrennte Produkte; Fotos allein zählen nicht', () => {
  const both = describeSpecialFlight(
    item('ram-2017-08-25t08270000', '2017-08-25T08:27:00Z', [
      'qdop-rgb-mosaic.tif',
      'rgb-mosaic.tif',
    ]),
  );
  assert.ok(both.dop.endsWith('t08270000-rgb-mosaic.tif'));
  assert.ok(both.qdop.endsWith('t08270000-qdop-rgb-mosaic.tif'));
  const quick = describeSpecialFlight(
    item('ram-2025-05-30t08090000', '2025-05-30T08:09:00Z', ['qdop-rgb-mosaic.tif']),
  );
  // Ein Quick-DOP ist kein DOP (eigene Ebene "Quick-DOP").
  assert.equal(quick.dop, null);
  assert.ok(quick.qdop.endsWith('-qdop-rgb-mosaic.tif'));
  assert.equal(flightsOf([quick], layer('ch-rm-qdop')).length, 1);
  assert.equal(flightsOf([quick], layer('ch-rm-dop')).length, 0);
  assert.equal(
    describeSpecialFlight(item('ram-2020-01-01t00000000', '2020-01-01T00:00:00Z', ['ebn-photo.jpg'])),
    null,
  );
  assert.equal(describeSpecialFlight(item('xyz-1', '2020-01-01T00:00:00Z', ['rgb-mosaic.tif'])), null);
});

test('ab 2026: RGBN-Mosaike sind DOP und gehen einem RGB-Mosaik vor', () => {
  const rgbn = describeSpecialFlight(
    item('kry-2026-08-19t10195100', '2026-08-19T10:19:51Z', ['rgbn-mosaic.tif']),
  );
  assert.ok(rgbn.dop.endsWith('-rgbn-mosaic.tif'));
  assert.equal(rgbn.qdop, null);
  const both = describeSpecialFlight(
    item('kry-2026-09-01t10000000', '2026-09-01T10:00:00Z', [
      'rgb-mosaic.tif',
      'rgbn-mosaic.tif',
    ]),
  );
  assert.ok(both.dop.endsWith('-rgbn-mosaic.tif'));
  const quick = describeSpecialFlight(
    item('ram-2027-01-01t00000000', '2027-01-01T00:00:00Z', ['qdop-rgbn-mosaic.tif']),
  );
  assert.ok(quick.qdop.endsWith('-qdop-rgbn-mosaic.tif'));
  assert.equal(quick.dop, null);
});

test('je Ebene zählt nur ihr Auftrag und Produkt; das Jahr folgt der nächsten Befliegung', () => {
  const entries = [
    describeSpecialFlight(item('kry-2016-07-20t09570000', '2016-07-20T09:57:00Z', ['rgb-mosaic.tif'])),
    describeSpecialFlight(item('kry-2016-08-08t07590000', '2016-08-08T07:59:00Z', ['rgb-mosaic.tif', 'dsm-hillshade.tif'])),
    describeSpecialFlight(item('kry-2023-08-20t09000000', '2023-08-20T09:00:00Z', ['rgb-mosaic.tif'])),
    describeSpecialFlight(item('ram-2017-08-25t08270000', '2017-08-25T08:27:00Z', ['rgb-mosaic.tif'])),
  ];
  const dop = flightsOf(entries, layer('ch-glamos-dop'));
  assert.equal(dop.length, 3);
  assert.equal(flightsOf(entries, layer('ch-glamos-dsm')).length, 1);
  assert.equal(flightsOf(entries, layer('ch-rm-dop')).length, 1);
  // live: das jüngste Jahr
  assert.equal(selectFlightYear(dop, null), 2023);
  // 2018 liegt näher an 2016 als an 2023
  assert.equal(selectFlightYear(dop, Date.UTC(2018, 0, 1)), 2016);
  assert.equal(selectFlightYear(dop, Date.UTC(2021, 0, 1)), 2023);
  // Das Kalenderjahr geht vor: der 2. Januar 2023 liegt weit vor der
  // Befliegung im August, zeigt aber trotzdem das Jahr 2023 – und die
  // Jahresmitte (Jahreseingabe der Zeitachse) trifft immer ihr Jahr.
  assert.equal(selectFlightYear(dop, Date.UTC(2023, 0, 2)), 2023);
  assert.equal(selectFlightYear(dop, Date.UTC(2016, 6, 1)), 2016);
  assert.equal(selectFlightYear([], null), null);
  // alle Befliegungen des Jahres gemeinsam
  assert.equal(flightsInYear(dop, 2016).length, 2);
});

test('Vorauswahl mit erweiterter bbox; COG-Stufe passend zur Auflösung', () => {
  const flight = { bbox: [8.35, 46.57, 8.36, 46.58] };
  const padded = paddedFlightBbox(flight);
  assert.ok(bboxIntersects(padded, [8.39, 46.6, 8.4, 46.61]));
  assert.ok(!bboxIntersects(flight.bbox, [8.39, 46.6, 8.4, 46.61]));
  const levels = [0.25, 0.5, 1, 2, 4].map((pixelSize) => ({ pixelSize }));
  assert.equal(chooseCogLevel(levels, 0.1), 0);
  assert.equal(chooseCogLevel(levels, 1), 2);
  assert.equal(chooseCogLevel(levels, 3), 3);
  assert.equal(chooseCogLevel(levels, 50), 4);
});

// Treppenpolygon wie die STAC-Geometrien (L-Form): Die Kerbe oben rechts
// liegt in der bbox, aber ausserhalb des Footprints.
const L_SHAPE = {
  type: 'Polygon',
  coordinates: [[[8, 46], [8.02, 46], [8.02, 46.01], [8.01, 46.01], [8.01, 46.02], [8, 46.02], [8, 46]]],
};

test('Footprint aus der STAC-Geometrie: Rechtecke im Footprint, in der Kerbe, am Rand', () => {
  const rings = flightFootprint(L_SHAPE);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 14);
  // Ganz im Footprint, ohne Ecke des Polygons im Rechteck.
  assert.equal(footprintIntersects(rings, [8.002, 46.002, 8.004, 46.004]), true);
  // In der Kerbe: in der bbox, aber ohne Daten.
  assert.equal(footprintIntersects(rings, [8.012, 46.012, 8.018, 46.018]), false);
  // Nur angeschnitten.
  assert.equal(footprintIntersects(rings, [8.015, 46.005, 8.03, 46.006]), true);
  // Rechteck umschliesst den ganzen Footprint.
  assert.equal(footprintIntersects(rings, [7.9, 45.9, 8.1, 46.1]), true);
  assert.equal(footprintIntersects(rings, [8.1, 46.1, 8.2, 46.2]), false);
  // MultiPolygon: beide Teile zählen; unbrauchbare Geometrie → null.
  const multi = flightFootprint({
    type: 'MultiPolygon',
    coordinates: [L_SHAPE.coordinates, [[[9, 47], [9.01, 47], [9.01, 47.01], [9, 47]]]],
  });
  assert.equal(multi.length, 2);
  assert.equal(footprintIntersects(multi, [9.006, 47.001, 9.008, 47.002]), true);
  assert.equal(flightFootprint(null), null);
  assert.equal(flightFootprint({ type: 'Point', coordinates: [8, 46] }), null);
  // Zwischenpunkte auf einer Geraden (1-km-Treppe) fallen weg, Ecken bleiben.
  const stairs = flightFootprint({
    type: 'Polygon',
    coordinates: [[[8, 46], [8.01, 46.00001], [8.02, 46], [8.02, 46.01], [8, 46.01], [8, 46]]],
  });
  assert.deepEqual(stairs[0], [8, 46, 8.02, 46, 8.02, 46.01, 8, 46.01, 8, 46]);
});

test('Gebiet aus der Asset-Beschreibung, bevorzugt vom DSM-Raster', () => {
  const description = (area) =>
    `Area: ${area}, TerrainModel: Digital Surface Model (DSM photogrammetric autocorrelation), SourceReferenceSystem: (EPSG:2056) CH1903+ / LV95_LN02, Acquisition time: 2025-09-06T11:26:00.00,2025-09-06T11:32:00.00`;
  const withAreas = {
    assets: {
      'kry-x-dsm-hillshade.tif': { description: description('OTHER') },
      'kry-x-dsm-raster.tif': { description: description('WEISSMIES') },
    },
  };
  assert.equal(flightArea(withAreas), 'WEISSMIES');
  assert.equal(flightArea({ assets: { 'a-rgb-mosaic.tif': { description: description('SILVRETTA_2nd') } } }), 'SILVRETTA_2nd');
  assert.equal(flightArea({ assets: { 'a.tif': { description: 'Commentary: none' } } }), null);
  const entry = describeSpecialFlight({
    id: 'kry-2025-09-06t11260000',
    bbox: [8, 46, 8.02, 46.02],
    geometry: L_SHAPE,
    properties: { datetime: '2025-09-06T11:26:00Z' },
    assets: {
      'kry-2025-09-06t11260000-dsm-raster.tif': { href: 'https://x/r.tif', description: description('WEISSMIES') },
    },
  });
  assert.equal(entry.area, 'WEISSMIES');
  assert.equal(entry.footprint.length, 1);
});
