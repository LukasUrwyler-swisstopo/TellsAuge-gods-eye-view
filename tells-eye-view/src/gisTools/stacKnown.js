import { msg, t } from '../i18n/index.js';

/**
 * @file Angaben zu Collections, die ihr Katalog nicht nennt. swisstopo
 * beschreibt die Spezialbefliegungen nur mit "Special flights carried out on
 * several mandates"; so fände sie weder ein Thema noch "Rapid Mapping".
 * @module gisTools/stacKnown
 */
const KNOWN = Object.freeze({
  'ch.swisstopo.spezialbefliegungen': {
    title: msg('Special flights (Rapid Mapping, cryosphere)'),
    themes: ['heights', 'ortho', 'pointcloud'],
    kinds: ['cog', 'copc'],
    text: 'Spezialbefliegungen Spezialbefliegung Rapid Mapping RapidMapping RAM Kryosphäre cryosphere KRY Gletscher glacier Naturgefahren Naturereignis Hochwasser Unwetter Erdrutsch Rutschung Bergsturz Murgang Trockenheit Orthophoto DOP QDOP DSM Punktwolke LiDAR point cloud',
  },
});

/** Eine Collection um das Bekannte ergänzt (sonst unverändert). */
export function withKnown(entry) {
  const known = Object.hasOwn(KNOWN, entry?.id) ? KNOWN[entry.id] : null;
  if (!known) return entry;
  return { ...entry, ...known, title: t(known.title), themes: [...new Set([...(entry.themes ?? []), ...known.themes])], text: `${entry.text || ''} ${known.text}` };
}
