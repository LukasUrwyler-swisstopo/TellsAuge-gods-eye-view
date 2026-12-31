import { t } from '../i18n/index.js';
import { alignGrid } from '../export/exportDialog.js';
import { createSwissimageYears, cubeAssets, readImage } from '../dataCube/cubeSources.js';
import { photoOverlay } from '../dataCube/cubeReport.js';
import { volumeText } from '../dataCube/cubeText.js';
import { cellField, createFormTool } from '../gisTools/formTool.js';
import { SOURCES, changeOverlay, toolReport } from '../gisTools/toolReport.js';
import { zoneOptions } from '../gisTools/clipAreas.js';
import { changeAxis, lineProfile } from './eventProfile.js';
import { Z95 } from './uncertainty.js';
import { addDifference, alignField, areaText, dateText, errorRows, loadDifference, num, orderWarning, pairBase, pairRasters, percent, signed, stableFields, stableJob, stableMissing, timeOf } from './changeInput.js';

/**
 * @file Ribbon ▸ Layout ▸ Ereignisdossier: aus zwei Höhenmodellen und einem
 * Polygon ein fertiger Bericht zu einem Bergsturz, Murgang oder Hochwasser: Bild
 * vorher und nachher, Höhenänderung, Längsprofil, Volumen mit Unsicherheit und die
 * grössten Änderungsflächen. Alles lässt sich als PDF sichern.
 * @module change/eventTool
 */

/** Längste Bildseite für den Bericht (Pixel). */
const PHOTO_SIDE = 1600;
const MAX_AREAS = 10;
let years = null;

/** Das Bild, das zeitlich am besten passt: vorher höchstens so neu wie das neuere Modell, nachher so alt wie das ältere. */
function bestImage(images, time, { after }) {
  const usable = images.filter((entry) => entry.time !== null && !entry.old && entry.centre);
  const pool = (usable.length ? usable : images.filter((entry) => entry.time !== null)).slice();
  if (!Number.isFinite(time)) return after ? pool[0] : pool.at(-1);
  // Jahresangaben liegen in der Jahresmitte: ein halbes Jahr Spielraum kostet weniger als ein falsches Jahr.
  const away = (entry) => Math.abs(entry.time - time) + (after ? entry.time < time - 86_400_000 * 2 : entry.time > time + 86_400_000 * 2) * 40 * 86_400_000;
  return pool.sort((a, b) => away(a) - away(b))[0];
}

const imageField = (form, id, label, model, after) => {
  const images = (form.extra ?? []).filter((entry) => entry.group === 'images');
  const { v } = form;
  if (!images.some((entry) => entry.id === v[id]) && v[id] !== 'none') v[id] = 'auto';
  const auto = bestImage(images, timeOf(form.source(model)), { after });
  return {
    id,
    type: 'select',
    label,
    title: t('Aerial image for the dossier. Automatic: the one whose date fits the height model best.'),
    value: v[id],
    options: [{ value: 'auto', label: `${t('Automatic')}${auto ? `: ${auto.label}` : ''}` }, { value: 'none', label: t('no image') }, ...images.map((entry) => ({ value: entry.id, label: entry.label }))],
    hint: form.extra === null ? t('Looking for data in the map view …') : !images.length ? t('No aerial image here: the dossier is made without it.') : '',
  };
};

export const createEventTool = (ctx) =>
  createFormTool(ctx, {
    id: 'event-report',
    icon: 'summarize',
    startLabel: () => t('New event dossier'),
    note: () => t('Makes a finished report on an event (landslide, rock avalanche, debris flow, flood) from two height models and a polygon: image before and after, height change, profile, volumes with ± range and the largest change areas. The report opens as a window and can be saved as PDF.'),
    values: () => ({ area: '', title: '', eventDate: '', author: '', remark: '', imageBefore: 'auto', imageAfter: 'auto', profile: 'auto', align: 'none', stable: 'outside', stableArea: '', resolution: 'auto', diffLayer: true }),
    rasters: () => pairRasters(),
    extra(own, again) {
      years ??= createSwissimageYears(own, () => again());
      return cubeAssets(own, { all: true, years });
    },
    env: ['epsg', 'validMin', 'validMax'],
    runLabel: () => t('Create dossier'),
    fields: (form) => [
      form.area('area', { label: t('Polygon around the event'), ...zoneOptions(Boolean((form.ctx.annotations?.list?.() || []).some((mark) => mark?.manual === true && mark.type === 'area'))), hint: t('Release area and deposit together, tight around the change: outside is measured how accurate the models are.') }),
      { id: 'title', type: 'text', lazy: true, maxLength: 100, label: t('Name of the event'), title: t('Title of the dossier, e.g. "Rock avalanche Blatten".'), value: form.v.title, placeholder: form.polygon('area')?.name ?? t('Event') },
      { id: 'eventDate', type: 'text', lazy: true, maxLength: 60, label: t('Date of the event'), title: t('Printed in the dossier; empty: only the dates of the surveys.'), value: form.v.eventDate, placeholder: t('e.g. 28.05.2025') },
      { id: 'remark', type: 'text', lazy: true, maxLength: 600, label: t('Remark'), title: t('One or two sentences for the summary, e.g. cause or damage.'), value: form.v.remark, placeholder: t('optional') },
      { id: 'author', type: 'text', lazy: true, maxLength: 80, label: t('Prepared by'), value: form.v.author, placeholder: t('optional') },
      imageField(form, 'imageBefore', t('Image before'), 'bId', false),
      imageField(form, 'imageAfter', t('Image after'), 'aId', true),
      form.line('profile', { label: t('Profile line'), title: t('Automatic: lengthwise through the change. Or draw your own line.'), base: [{ value: 'auto', label: t('Automatic (lengthwise through the change)') }] }),
      { ...alignField(form.v), warning: orderWarning(form) },
      { id: 'diffLayer', type: 'check', label: t('Also add DSM-DIFF, change areas and profile line as layers'), value: form.v.diffLayer },
      ...stableFields(form, ['outside', 'polygon']).map((field) => ({ ...field, advanced: true, section: 'parameter' })),
      cellField(form.v),
    ],
    missing: (form) => (form.polygon('area') ? stableMissing(form) : t('Next: choose or draw the polygon around the event.')),
    async run(job) {
      const input = await loadDifference(job, { around: 0.6, most: 9_000_000, stable: (area) => stableJob(job, area.work, area.ring) });
      const { area, dh: raw, older } = input;
      const { work } = area;
      const newer = { ...older, values: older.values.map((v, i) => v + raw.values[i]) };
      const stable = stableJob(job, work, area.ring);
      let result = null;
      let change = null;
      try {
        result = await job.work('volume', { dh: { ...raw, values: raw.values.slice() }, ring: area.ring, stable, bias: true, lod: 'auto' }, 0.55, 0.65, t('Measuring the accuracy on stable terrain …'));
      } catch (error) {
        // Ohne genug stabiles Gelände: Volumen ohne ± statt gar kein Dossier.
        if (error?.code !== 'few-stable') throw error;
        result = await job.work('volume', { dh: { ...raw, values: raw.values.slice() }, ring: area.ring, stable: { mode: 'auto' }, bias: false, lod: 0.5 }, 0.55, 0.65).catch(() => {
          throw error;
        });
      }
      const { total, gain, loss, error, lod } = result;
      const dh = { ...result.dh, epsg: work.epsg };
      change = await job.work('areas', { dh: { ...dh, values: dh.values.slice() }, stable: { mode: 'auto' }, threshold: lod, bias: false, minArea: Math.max(100, 25 * dh.res ** 2), holes: 25, smooth: true, tolerance: 0.75, kinds: 'both' }, 0.65, 0.72, t('Outlining the changed areas …'));

      // Profil: gezeichnet oder längs durch die Änderung.
      const drawn = job.v.profile === 'auto' ? null : (ctx.annotations?.lines?.() ?? []).find((line) => line.id === job.v.profile);
      const path = drawn ? drawn.coordinates.map(([lon, lat]) => work.forward(lon, lat).slice(0, 2)) : changeAxis(dh, lod);
      const shift = error ? error.bias : 0;
      const profile = path ? lineProfile(path, [older, newer]) : null;

      // Bilder vorher / nachher auf demselben Ausschnitt.
      const images = (job.extra ?? []).filter((entry) => entry.group === 'images');
      const [x0, y0, x1, y1] = area.bbox;
      const pad = 0.12 * Math.max(x1 - x0, y1 - y0);
      const box = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
      const frame = alignGrid(box, Math.max(0.1, Math.max(box[2] - box[0], box[3] - box[1]) / PHOTO_SIDE));
      const pictures = [];
      const missed = [];
      const wanted = [
        ['imageBefore', 'bId', false, t('Before')],
        ['imageAfter', 'aId', true, t('After')],
      ];
      for (const [i, [field, model, after, label]] of wanted.entries()) {
        const choice = job.v[field];
        const image = choice === 'none' ? null : choice === 'auto' ? bestImage(images, timeOf(job.source(model)), { after }) : images.find((entry) => entry.id === choice);
        if (!image) continue;
        job.progress(0.74 + 0.12 * i, t('Reading the aerial images …'));
        try {
          const rgba = await readImage(ctx, image, frame, work, { signal: job.signal });
          let filled = 0;
          for (let o = 3; o < rgba.length; o += 4) filled += rgba[o] ? 1 : 0;
          if (!filled) missed.push(`${label}: ${image.label}`);
          else pictures.push({ diff: photoOverlay({ grid: frame, frames: [rgba] }, 0, image.label), text: `${label}: ${image.label}` });
        } catch (failure) {
          if (failure?.name === 'AbortError') throw failure;
          console.warn('[Event] image failed:', failure);
          missed.push(`${label}: ${image.label}`);
        }
      }
      job.check();

      const name = job.v.title.trim() || area.name;
      const ci = (part) => (error ? Z95 * part.sigma : null);
      const volume = (part) => volumeText(part.volume, ci(part));
      const wgs = ([x, y]) => work.inverse(x, y).slice(0, 2);
      if (job.v.diffLayer) {
        addDifference(ctx, { ...input, dh }, `DSM-DIFF · ${name}`);
        if (change.areas.length)
          ctx.addFeatureLayer({
            name: `${t('Change areas')} · ${name}`,
            geometry: 'polygon',
            style: { fillOpacity: 0.25, strokeWidth: 2 },
            features: change.areas.map((entry, i) => ({ name: `${entry.kind === 'loss' ? t('Loss', { context: 'change' }) : t('Gain', { context: 'change' })} ${i + 1}`, geometry: { type: 'Polygon', coordinates: entry.rings.map((ring) => [...ring, ring[0]].map(wgs)) }, style: entry.kind === 'loss' ? { fillColor: '#c0392b', strokeColor: '#c0392b' } : { fillColor: '#1f6fb5', strokeColor: '#1f6fb5' }, properties: { [`${t('Area')}_m2`]: Math.round(entry.area), [`${t('Volume')}_m3`]: Math.round(entry.volume) } })),
          });
        if (path && !drawn) ctx.addFeatureLayer({ name: `${t('Profile line')} · ${name}`, geometry: 'line', features: [{ name: t('Profile line'), geometry: { type: 'LineString', coordinates: path.map(wgs) }, properties: {} }] });
      }
      const gap = total.area < 0.95 * result.polygonArea;
      const swiss = work.epsg === 2056;
      const figures = [
        {
          title: error ? t('Volume (± 95 % range)') : t('Volume'),
          rows: [
            { label: t('Loss (release, erosion)'), value: volume(loss), strong: true },
            { label: t('Gain (deposit)'), value: volume(gain), strong: true },
            { label: t('Net volume (all cells)'), value: volume(total) },
            { label: t('Greatest decrease / increase'), value: `${signed(result.min)} / ${signed(result.max)} m` },
            { label: t('Area with loss / gain'), value: `${areaText(loss.area)} / ${areaText(gain.area)}` },
          ],
        },
        ...(error ? [{ title: t('Accuracy'), rows: errorRows(error, result.stableArea) }] : []),
      ];
      const fall = profile ? { top: Math.max(...profile.heights[1].filter(Number.isFinite)), low: Math.min(...profile.heights[1].filter(Number.isFinite)) } : null;
      const report = toolReport({
        title: `${t('Event dossier')} · ${name}`,
        summary: [
          job.v.eventDate.trim() ? t('Event of {date}.', { date: job.v.eventDate.trim() }) : '',
          job.v.remark.trim(),
          t('Between the surveys of {before} and {after}, the area lost {loss} (on {lossArea}) and gained {gain} (on {gainArea}).', { before: dateText(input.base), after: dateText(input.newer), loss: volumeText(loss.volume, ci(loss), { plain: true }), lossArea: areaText(loss.area), gain: volumeText(gain.volume, ci(gain), { plain: true }), gainArea: areaText(gain.area) }),
          t('The surface fell by up to {low} m and rose by up to {high} m.', { low: num(Math.abs(Math.min(0, result.min)), 1), high: num(Math.max(0, result.max), 1) }),
          gap ? t('{share} of the polygon has no data; the volume applies only to the rest.', { share: percent(1 - total.area / result.polygonArea) }) : '',
          error ? '' : t('There was too little stable terrain to measure the accuracy: the volumes have no ± range.'),
        ],
        base: [
          ...(job.v.eventDate.trim() ? [{ label: t('Date of the event'), value: job.v.eventDate.trim() }] : []),
          ...pairBase({ ...input, dh }),
          { label: t('Area'), value: `${area.name} · ${areaText(result.polygonArea)}` },
          ...(job.v.author.trim() ? [{ label: t('Prepared by'), value: job.v.author.trim() }] : []),
        ],
        method: [
          t('Height change = newer minus older height model, cell by cell; volume = sum of the height changes × cell area.'),
          error ? t('Offset and accuracy were measured on the stable terrain; changes below the level of detection ({lod} m) count neither as loss nor as gain. The ± range contains the spatial correlation of the errors.', { lod: num(lod, 2) }) : t('Changes below {lod} m count neither as loss nor as gain.', { lod: num(lod, 2) }),
          t('Limits: loosened rock takes up more space than solid rock, so loss and gain need not be equal. Under water, snow or vegetation the surface is not the ground. Loss and gain in the same place between the two surveys cancel each other.'),
        ],
        sources: [SOURCES.wheaton, error ? SOURCES.rolstad : '', error ? SOURCES.hugonnet : '', input.found ? SOURCES.nuth : ''],
        figures,
        charts: profile
          ? [
              {
                title: drawn ? `${t('Profile')} · ${drawn.name}` : t('Profile lengthwise through the change'),
                note: t('Grey: before ({before}). Orange: after ({after}). Length {length} m, height difference {fall} m.', { before: dateText(input.base), after: dateText(input.newer), length: num(profile.length), fall: num(fall.top - fall.low) }),
                chart: { lines: [{ points: profile.points(0), color: [120, 128, 138], label: t('Before') }, { points: profile.points(1), color: [214, 110, 20], label: t('After') }], x: { label: t('Distance (m)') }, y: { label: t('Height (m)') } },
              },
              {
                title: t('Height change along the profile'),
                chart: { lines: [{ points: profile.change(shift), color: [31, 111, 181] }], x: { label: t('Distance (m)') }, y: { label: `${t('Height change')} (m)`, zero: true } },
              },
            ]
          : [],
        tables: [
          { title: t('The largest areas'), head: ['Nr.', t('Type'), t('Area'), t('Volume'), t('Mean dh'), t('Extreme')], rows: change.areas.slice(0, MAX_AREAS).map((entry, i) => [String(i + 1), entry.kind === 'loss' ? t('Loss', { context: 'change' }) : t('Gain', { context: 'change' }), areaText(entry.area), volumeText(entry.volume), `${signed(entry.mean)} m`, `${signed(entry.extreme)} m`]) },
        ],
        pictures: [...pictures, { diff: changeOverlay(dh, lod), text: t('Height change and level of detection') }],
        polygon: swiss ? area.ring : null,
        areaName: name,
      });
      return {
        rows: figures[0].rows,
        kind: gap || missed.length || !error || input.coarser ? 'warn' : 'ok',
        text: [
          t('The dossier is finished: check it and save it as PDF.'),
          missed.length ? t('Without image, because it has no data here: {names}.', { names: missed.join('; ') }) : '',
          error ? '' : t('There was too little stable terrain to measure the accuracy: the volumes have no ± range.'),
          swiss ? '' : t('Maps and images are only available in Switzerland (LV95).'),
          input.coarser ? t('Calculated with {res} m cells, because the area is large. A smaller polygon gives finer cells.', { res: num(input.res, 1) }) : '',
        ].filter(Boolean).join(' '),
        report,
      };
    },
  });
