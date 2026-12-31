import { advanced } from './environment.js';
import { rampCss } from '../data/colorRamps.js';
import { formatNumber, t } from '../i18n/index.js';
import { BREP_COLORS } from './brepLayer.js';
import { SPLAT_COLORS } from './splatLayer.js';
import { WIRE_COLORS } from './wireLayer.js';

/**
 * @file Regler für 3D-Splatting, 3D-Kantenmodell und 3D-BRep im Register "Symbology"
 * (settings/activeLayerSettings.js). Regler `style:…` ändern den Stil
 * (`symbology`), die übrigen (Verlauf, Wertebereich) den Eintrag selbst.
 * Dieselben Angaben stehen schon in den Werkzeugen (`displayFields`).
 * @module gisTools/sceneStyle
 */

const sizeTitle = () => t('100 % closes the surface. Smaller shows the single discs, larger closes gaps.');
const softTitle = () => t('Blends overlapping discs (Gaussian falloff). 0 = hard-edged discs, somewhat faster.');
const reliefTitle = () => t('Light from the north-west on the orientation of each disc');
const widthTitle = () => t('Width of the lines on the screen in pixels');
const edgesTitle = () => t('Draws the common edges of the faces as lines.');
const faceLight = () => t('Light from the north-west: how strongly the direction of a face changes its brightness');
const hiddenTitle = () => t('How strongly edges behind the map surface shine through; 0 = hidden');
const frontTitle = () => t('The map surface (terrain, Google 3D) differs from the point cloud by a few metres. The model is drawn in front of everything closer than this behind it.');
const percent = (value) => `${Math.round(value * 100)} %`;
const slider = (param, label, title, value, [min, max, step], text) => ({ param: `style:${param}`, type: 'slider', label, title, min, max, step, value, text: text(value) });
const metres = (value) => `${formatNumber(value)} m`;

/** Verlauf und Höhenbereich, wenn nach Höhe gefärbt wird. */
function rampControls(entry, ramps, { range = true } = {}) {
  const round = (value) => Math.round(value * 10) / 10;
  return [
    { param: 'ramp', type: 'select', label: t('Colour ramp'), value: entry.ramp, options: ramps, preview: rampCss(entry.ramp, entry.invert) },
    { param: 'invert', type: 'check', label: t('Invert colour ramp'), value: Boolean(entry.invert) },
    ...(range
      ? [
          { param: 'min', type: 'number', label: `${t('Lowest colour at')} (m)`, value: round(entry.range[0]), step: 1 },
          { param: 'max', type: 'number', label: `${t('Highest colour at')} (m)`, value: round(entry.range[1]), step: 1 },
        ]
      : []),
  ];
}
const colorChoice = (names, value) => ({ param: 'style:colors', type: 'select', label: t('Colours'), value, options: Object.entries(names).map(([id, label]) => ({ value: id, label: t(label) })) });
const frontControl = (value) => slider('front', t('In front of the map'), frontTitle(), value, [0, 50, 1], metres);

const field = (id, label, value, [min, max, step], title = '', scale = 1) => ({ id: `style:${id}`, type: 'number', label, title, value: Math.round(value * scale * 100) / 100, min, max, step });

/** Darstellung schon im Werkzeug wählen; Anteile in Prozent. `setDisplay` übernimmt sie. */
export const DISPLAY_FIELDS = Object.freeze({
  brep: (style, first) => [
    ...(style.colors === 'single' ? [{ id: 'style:color', type: 'color', label: t('Face colour'), title: t('One colour for all faces'), value: style.color }] : []),
    { id: 'style:edges', type: 'check', label: t('Show edges'), title: edgesTitle(), value: style.edges },
    ...(style.edges ? [{ id: 'style:edgeColor', type: 'color', label: t('Edge colour'), title: edgesTitle(), value: style.edgeColor }, field('width', t('Line width (px)'), style.width, [0.5, 6, 0.1], widthTitle())] : []),
    advanced(field('relief', t('Shading (relief, %)'), style.relief, [0, 100, 5], faceLight(), 100), first.relief * 100),
    advanced(field('front', t('In front of the map (m)'), style.front, [0, 50, 1], frontTitle()), first.front),
  ],
  splat: (style, first) => [
    field('size', t('Disc size (%)'), style.size, [10, 300, 5], sizeTitle(), 100),
    advanced(field('soft', t('Softness (%)'), style.soft, [0, 100, 5], softTitle(), 100), first.soft * 100),
    advanced(field('relief', t('Shading (relief, %)'), style.relief, [0, 100, 5], reliefTitle(), 100), first.relief * 100),
    advanced(field('front', t('In front of the map (m)'), style.front, [0, 50, 1], frontTitle()), first.front),
  ],
  wire: (style, first) => [
    ...(style.colors === 'single' ? [{ id: 'style:color', type: 'color', label: t('Line colour'), value: style.color }] : []),
    field('width', t('Line width (px)'), style.width, [0.5, 6, 0.1], widthTitle()),
    field('hidden', t('Hidden edges (%)'), style.hidden, [0, 100, 5], hiddenTitle(), 100),
    advanced(field('front', t('In front of the map (m)'), style.front, [0, 50, 1], frontTitle()), first.front),
  ],
});
/** Eine Angabe aus `displayFields` als Änderung des Stils, oder null. */
export function displayPatch(id, value) {
  if (!id.startsWith('style:')) return null;
  const key = id.slice(6);
  return { [key]: ['size', 'soft', 'relief', 'hidden'].includes(key) && String(value).trim() !== '' ? Number(value) / 100 : value };
}

/** @param {object} entry aus `styles()` des Ergebnis-Layers */
export function sceneControls(entry, ramps) {
  const { kind, symbology: style } = entry;
  if (kind === 'brep')
    return [
      colorChoice(BREP_COLORS, style.colors),
      ...(style.colors === 'single' ? [{ param: 'style:color', type: 'color', label: t('Face colour'), value: style.color }] : []),
      ...(['height', 'slope'].includes(style.colors) ? rampControls(entry, ramps, { range: style.colors === 'height' }) : []),
      { param: 'style:edges', type: 'check', label: t('Show edges'), title: edgesTitle(), value: style.edges },
      ...(style.edges ? [{ param: 'style:edgeColor', type: 'color', label: t('Edge colour'), value: style.edgeColor }, slider('width', t('Line width'), widthTitle(), style.width, [0.5, 6, 0.1], (value) => `${formatNumber(value)} px`)] : []),
      slider('relief', t('Shading (relief)'), faceLight(), style.relief, [0, 1, 0.05], percent),
      frontControl(style.front),
    ];
  if (kind === 'splat') {
    const { photo, ...others } = SPLAT_COLORS;
    const byHeight = style.colors === 'height' || (style.colors === 'photo' && !entry.hasPhoto);
    return [
      colorChoice(entry.hasPhoto ? { photo, ...others } : others, byHeight ? 'height' : style.colors),
      ...(byHeight ? rampControls(entry, ramps) : []),
      slider('size', t('Disc size'), sizeTitle(), style.size, [0.1, 3, 0.05], percent),
      slider('soft', t('Softness'), softTitle(), style.soft, [0, 1, 0.05], percent),
      slider('relief', t('Shading (relief)'), reliefTitle(), style.relief, [0, 1, 0.05], percent),
      frontControl(style.front),
    ];
  }
  return [
    colorChoice(WIRE_COLORS, style.colors),
    ...(style.colors === 'single' ? [{ param: 'style:color', type: 'color', label: t('Line colour'), value: style.color }] : rampControls(entry, ramps, { range: style.colors === 'height' })),
    slider('bend', t('Only edges with a bend from'), t('Angle between the two faces at an edge: 0° shows all edges, from about 20° on ridges, roof edges and scarps remain. The border always stays.'), style.bend, [0, 90, 1], (value) => (value ? `${formatNumber(value)}°` : t('All edges'))),
    slider('width', t('Line width'), widthTitle(), style.width, [0.5, 6, 0.1], (value) => `${formatNumber(value)} px`),
    slider('hidden', t('Hidden edges'), hiddenTitle(), style.hidden, [0, 1, 0.05], percent),
    frontControl(style.front),
  ];
}
