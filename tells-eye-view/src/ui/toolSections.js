import { reactive } from 'vue';

/**
 * @file Auf- und zugeklappte Abschnitte der Werkzeuge, für Pane und Pop-up
 * gemeinsam. "Erweiterte Einstellungen" beginnt zugeklappt: Mit den Vorgaben
 * rechnet jedes Werkzeug; der Titel nennt, wie viele Einstellungen darin
 * stehen und wie viele geändert sind.
 * @module ui/toolSections
 */
const open = reactive({});

const keyOf = (tool, section) => `${tool}|${section.key}`;

/** Felder in Abschnitte teilen: Ein Feld mit `heading` beginnt einen neuen. */
export function sectionsOf(fields) {
  const sections = [];
  for (const field of fields) {
    if (field.heading || !sections.length) sections.push({ key: field.sectionKey ?? field.heading ?? '', heading: field.heading ?? '', hint: field.headingHint ?? '', fields: [] });
    sections.at(-1).fields.push(field);
  }
  return sections;
}

export const sectionOpen = (tool, section) => !section.heading || (open[keyOf(tool, section)] ?? section.key !== 'advanced');
export function toggleSection(tool, section) {
  open[keyOf(tool, section)] = !sectionOpen(tool, section);
}
/** Zahl der Einstellungen, die nicht mehr der Vorgabe entsprechen. */
export const changedIn = (section) => section.fields.filter((field) => field.changed).length;
