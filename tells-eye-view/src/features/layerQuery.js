import { OPERATORS, byAttribute } from './selection.js';

/**
 * @file Definitionsabfrage eines Vektor-Layers (wie "Definition Query" in
 * ArcGIS Pro): Nur Features, die sie erfüllen, gehören gerade zum Layer –
 * auf der Karte, in der Attributtabelle, bei Auswahl, Beschriftung,
 * Klassierung und Export. Die Daten selbst bleiben unverändert.
 *
 * Eine Abfrage: `{match: 'all'|'any', clauses: [{field, operator, value}]}`;
 * die Vergleiche sind dieselben wie bei "Nach Attributen auswählen".
 * @module features/layerQuery
 */

export const MAX_CLAUSES = 10;

/** Nur gültige Angaben; ohne Bedingung null. */
export function cleanQuery(query) {
  const clauses = (Array.isArray(query?.clauses) ? query.clauses : [])
    .filter((clause) => clause?.field && OPERATORS.includes(clause.operator))
    .slice(0, MAX_CLAUSES)
    .map(({ field, operator, value }) => ({ field: String(field).slice(0, 120), operator, value: operator === 'empty' ? '' : String(value ?? '').slice(0, 200) }));
  return clauses.length ? { match: query.match === 'any' ? 'any' : 'all', clauses } : null;
}

/** Features, welche die Abfrage erfüllen (ohne Abfrage dieselbe Liste). */
export function applyQuery(features, query) {
  if (!query) return features;
  const hits = query.clauses.map(({ field, operator, value }) => new Set(byAttribute(features, field, operator, value)));
  return features.filter((feature) => (query.match === 'any' ? hits.some((set) => set.has(feature)) : hits.every((set) => set.has(feature))));
}

/** Die Abfrage als SQL-Text, zum Lesen. */
export function queryText(query) {
  if (!query) return '';
  const literal = (value) => (value.trim() !== '' && Number.isFinite(Number(value)) ? value.trim() : `'${value.replace(/'/g, "''")}'`);
  const one = ({ field, operator, value }) => {
    const name = `"${field.replace(/^@/, '')}"`;
    if (operator === 'empty') return `${name} IS NULL`;
    if (operator === 'contains') return `${name} LIKE '%${value.replace(/'/g, "''")}%'`;
    return `${name} ${operator === '!=' ? '<>' : operator} ${literal(value)}`;
  };
  return query.clauses.map(one).join(query.match === 'any' ? ' OR ' : ' AND ');
}
