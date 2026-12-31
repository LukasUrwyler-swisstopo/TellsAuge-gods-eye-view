import { textBytes } from '../export/exportFormats.js';
import { layerMetadata, qmdText } from '../export/layerMetadata.js';
import { formatNumber, msg, t } from '../i18n/index.js';
import { brepFiles, facesOf, mergeBrepStyle, paintBrepTile } from './brepLayer.js';
import { checkBrep } from './brepModel.js';
import { createBrepScene } from './brepScene.js';
import { mergeSplatStyle, modelBox, splatPly, splatTile } from './splatLayer.js';
import { checkSplats } from './splatModel.js';
import { createSplatScene } from './splatScene.js';
import { mergeWireStyle, paintWireTile, shownEdges, wireFeatures } from './wireLayer.js';
import { checkWire } from './wireModel.js';
import { createWireScene } from './wireScene.js';

/**
 * @file Ergebnisse, die als 3D-Körper in der Szene stehen statt als Bild auf dem
 * Gelände zu liegen: 3D-Splatting, 3D-Kantenmodell und 3D-BRep. Der
 * Ergebnis-Layer (analysisLayer.js) behandelt alle gleich; hier steht, was sie unterscheidet.
 * Ein Eintrag hat `model` (Daten), `place` (Lage auf dem Globus, splatLayer.js
 * `placeModel`) und `symbology` (Stil).
 * @module gisTools/sceneKinds
 */

/**
 * Export in fertige Dateien samt Metadaten (QMD); `about()` wie in exportDialog.js.
 * @param {(name: string) => object[]} filesOf die Dateien, die wichtigste zuerst
 */
function fileExport(entry, crs, about, { kind, facts, filesOf }) {
  return {
    kind: 'files',
    files: async (name) => {
      const [x0, y0, , x1, y1] = modelBox(entry.model);
      const meta = layerMetadata({ kind, title: entry.name, about: await about(), crs, box: [x0, y0, x1, y1], facts });
      const files = filesOf(name);
      return [...files, { name: `${name}.qmd`, bytes: textBytes(qmdText(meta, files[0].name)), type: 'application/xml' }];
    },
  };
}
const originFact = ({ model }) => t('Coordinates in the file are distances in metres from the origin {origin}.', { origin: model.origin.join(' / ') });

export const SCENE_KINDS = Object.freeze({
  splat: {
    icon: 'grain',
    dataType: msg('3D splatting of this session ({n} discs)'),
    size: ({ model }) => model.count,
    style: mergeSplatStyle,
    check: checkSplats,
    scene: createSplatScene,
    paintTile(entry, project, canvas, x, y, level, size) {
      const rgba = splatTile(entry, project, x, y, level, size);
      const context = rgba && canvas.getContext('2d');
      if (!context) return;
      const image = context.createImageData(size, size);
      image.data.set(rgba);
      context.putImageData(image, 0, 0);
    },
    exportOf: (entry, crs, about) =>
      fileExport(entry, crs, about, {
        kind: 'pointcloud',
        facts: [`${t('Discs')}: ${formatNumber(entry.model.count)}`, originFact(entry)],
        filesOf: (name) => [{ name: `${name}.ply`, bytes: splatPly(entry, crs.epsg), type: 'application/octet-stream' }],
      }),
  },
  wire: {
    icon: 'deployed_code',
    dataType: msg('3D edge model of this session ({n} edges)'),
    size: shownEdges,
    style: mergeWireStyle,
    check: checkWire,
    scene: createWireScene,
    paintTile: paintWireTile,
    exportOf: (entry, crs) => ({ kind: 'vector', vector: { layerId: entry.id, features: () => wireFeatures(entry, crs.inverse) } }),
  },
  brep: {
    icon: 'diamond',
    dataType: msg('3D BRep of this session ({n} faces)'),
    size: facesOf,
    style: mergeBrepStyle,
    check: checkBrep,
    scene: createBrepScene,
    paintTile: paintBrepTile,
    exportOf: (entry, crs, about) =>
      fileExport(entry, crs, about, {
        kind: 'mesh',
        facts: [`${t('Faces')}: ${formatNumber(facesOf(entry))}`, `OBJ: ${originFact(entry)}`],
        filesOf: (name) => brepFiles(entry, crs.epsg, name),
      }),
  },
});
