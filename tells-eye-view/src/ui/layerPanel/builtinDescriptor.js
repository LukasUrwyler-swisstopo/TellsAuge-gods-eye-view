import { FACT_LABELS, layerContextFacts } from '../layerContextFacts.js';
import { layerSources } from '../../probe/layerSources.js';
import { layerExtent } from '../zoomToLayer.js';
import { t } from '../../i18n/index.js';

/**
 * Ein fest eingebauter Layer für das Pop-up "Layer-Eigenschaften"
 * (features/layerDetails.js): sein Steckbrief (layerContextFacts.js), seine
 * Quellen und die Ausdehnung, die er für "Auf Layer zoomen" nennt.
 * @param {string} layerId
 * @param {object} [module]
 * @returns {object} `descriptor`
 */
export function builtinDescriptor(layerId, module) {
  const { about, order, facts } = layerContextFacts(layerId);
  const { texts, links } = layerSources(layerId);
  const fact = (key) => {
    const found = facts.find(({ label }) => label === FACT_LABELS[key]);
    return found ? (found.code ? found.value : t(found.value)) : '';
  };
  const row = (key) => (fact(key) ? [{ label: t(FACT_LABELS[key]), value: fact(key) }] : []);
  const crs = fact('crs');
  return {
    source: [
      ...row('type'),
      ...row('resolution'),
      ...row('delivery'),
      ...row('coverage'),
      ...row('time'),
      ...row('updates'),
      ...(texts.length ? [{ label: t('Source'), value: texts.join('\n') }] : []),
    ],
    links,
    epsg: Number(/EPSG:(\d+)/.exec(crs)?.[1]) || 4326,
    shown: crs && (crs.match(/EPSG:\d+/g)?.length ?? 0) > 1 ? crs : '',
    heights: fact('heights'),
    approx: typeof module?.getExtent !== 'function',
    extent: () => layerExtent(layerId, module),
    about: {
      abstract: [about, order].filter(Boolean).map((text) => t(text)).join('\n'),
      organisations: [],
      licences: [fact('license')].filter(Boolean),
    },
  };
}
