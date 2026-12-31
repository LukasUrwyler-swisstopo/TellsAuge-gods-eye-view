import { formatNumber, t, tn } from '../i18n/index.js';
import { BATCH_TOOLS, createDiffTool } from '../gisTools/batch.js';
import { applyValues, quietContext } from '../gisTools/hiddenTool.js';
import { DSM_DIFF_LAYER_ID } from '../geoprocessing/dsmDiffLayer.js';
import { refreshToolSources } from '../gisTools/rasterSources.js';
import { refreshClouds } from '../gisTools/pointCloudTools.js';
import { createListStore, newId } from './store.js';
import { MAX_STEPS, RECIPE_KEY, addStep, plainValue, rollForward, validRecipe, valuesFor, withoutStep } from './recipe.js';

/**
 * @file Ribbon ▸ Workflow ▸ Rezept: Rechenschritte aufnehmen und mit anderen
 * Eingängen wiederholen, z.B. jedes Jahr mit der neuen Befliegung.
 *
 * Aufgenommen wird, was die Werkzeuge ohnehin rechnen; wiederholt wird mit
 * unsichtbaren Instanzen derselben Werkzeuge (hiddenTool.js), also nie anders als
 * von Hand. Die Aufnahme läuft weiter, wenn das Pane zu ist.
 * @module workflow/recipeTool
 */

const ID = 'recipe';
/** Werkzeuge, deren Rechnung sich ohne Klick in die Karte wiederholen lässt. */
const RECORDABLE = new Set([...BATCH_TOOLS, 'event-report']);

/**
 * @param {object} ctx gisTools/index.js
 * @param {object} options
 * @param {Record<string, Function>} options.factories Werkzeug-Id → Erzeuger
 * @param {Storage} [options.storage]
 */
export function createRecipes(ctx, { factories, storage = undefined }) {
  const make = { 'dsm-diff': createDiffTool, ...factories };
  const store = createListStore(RECIPE_KEY, validRecipe, storage);
  /** Laufende Aufnahme {steps, slots}, oder null. */
  let recording = null;
  /** Werkzeug-Id → {view, outputs} der sichtbaren Werkzeuge. */
  const watched = new Map();
  let state = null;
  let running = null;

  const find = (id) => store.list().find((recipe) => recipe.id === id) ?? null;

  // ── Aufnahme ──
  /** Kontext eines sichtbaren Werkzeugs, der sein Formular und seine Ergebnisse mitliest. */
  function contextFor(id) {
    if (!RECORDABLE.has(id)) return ctx;
    const own = { view: null, outputs: null };
    watched.set(id, own);
    const put = (value) => ({ value, enumerable: true });
    const note = (prefix, name, out) => {
      if (out !== null && out !== undefined) own.outputs?.push({ id: `${prefix}${out}`, name });
      return out;
    };
    return Object.create(ctx, {
      publish: put((key, view) => {
        own.view = view;
        ctx.publish(key, view);
      }),
      addAnalysisResult: put((result) => note('analysis:', result.name, ctx.addAnalysisResult(result))),
      addDsmDiff: put((result, options) => note('diff:', options?.name ?? 'DSM-DIFF', ctx.addDsmDiff(result, options))),
      addFeatureLayer: put((layer) => note('', layer.name, ctx.addFeatureLayer(layer))),
    });
  }
  function record(step) {
    if (!recording || recording.steps.length >= MAX_STEPS) return;
    addStep(recording, step);
    ctx.toast(t('Recorded as step {n}: {tool}', { n: recording.steps.length, tool: step.label }));
    present();
  }
  /** Um "Berechnen" eines sichtbaren Werkzeugs herum: nach dem Lauf wird daraus ein Schritt. */
  function around(id, action, run) {
    const own = watched.get(id);
    if (!recording || action !== 'compute' || !own) return run();
    const [fields, session] = [own.view?.fields ?? [], recording];
    own.outputs = [];
    const result = run();
    void Promise.resolve(result)
      .then(() => {
        const { outputs } = own;
        own.outputs = null;
        const { message, rows, busy } = own.view ?? {};
        if (recording !== session || busy || message?.kind === 'error' || !(outputs.length || rows?.length)) return;
        record({ tool: id, label: ctx.toolLabel?.(id) ?? id, fields, outputs });
      })
      .catch((error) => {
        own.outputs = null;
        console.warn('[Recipe] step not recorded:', error);
      });
    return result;
  }
  /** Die DSM-Differenz hat einen eigenen Rahmen (geoprocessing/dsmDiffTool.js). */
  const recordDiff = ({ fields, id, name }) => record({ tool: 'dsm-diff', label: ctx.toolLabel?.('dsm-diff') ?? 'DSM-DIFF', fields, outputs: [{ id: `diff:${id}`, name }] });

  // ── Wiederholen ──
  /** Eine unsichtbare Instanz eines Schritts. `prefix`: vor jedem Namen. */
  function hidden(step, frame, prefix = '') {
    const own = { view: null, outputs: [], settle: null };
    const put = (value) => ({ value, enumerable: true });
    const named = (name) => `${prefix}${name}`;
    const keep = (kind, name, out) => {
      if (out !== null && out !== undefined) own.outputs.push({ id: `${kind}${out}`, name });
      return out;
    };
    own.tool = make[step.tool](
      Object.create(quietContext(ctx, frame), {
        publish: put((_id, view) => {
          own.view = view;
          if (!view?.busy) own.settle?.();
        }),
        addAnalysisResult: put((result) => keep('analysis:', named(result.name), ctx.addAnalysisResult({ ...result, name: named(result.name), ...(result.group ? { group: { ...result.group, name: named(result.group.name) } } : {}) }))),
        addDsmDiff: put((result, options) => keep('diff:', named(options.name), ctx.addDsmDiff(result, { ...options, name: named(options.name) }))),
        addFeatureLayer: put((layer) => keep('', named(layer.name), ctx.addFeatureLayer({ ...layer, name: named(layer.name) }))),
      }),
    );
    own.prepare = async (values) => {
      await own.tool.open();
      await own.tool.refresh?.();
      applyValues(own.tool, () => own.view?.fields, values.filter(([, value]) => value !== null));
    };
    own.run = async () => {
      const button = own.view?.actions?.find(({ id }) => id === 'compute');
      if (!button || button.disabled) throw new Error(own.view?.fields?.map((field) => field.warning).find(Boolean) || own.view?.message?.text || t('An input is missing.'));
      const pending = own.tool.action('compute');
      if (pending?.then) await pending;
      else if (own.view?.busy) await new Promise((resolve) => (own.settle = resolve));
      own.settle = null;
      await Promise.resolve();
      const message = own.view?.message;
      if (message?.kind === 'error') throw new Error(message.text);
    };
    return own;
  }
  const frameNow = () => ({ area: ctx.area(), areas: [...(ctx.annotations?.list?.() ?? [])] });
  /** Die DSM-Differenz legt ihr Ergebnis selbst ab: der neuste Eintrag des Layers ist ihres. */
  const lastDiff = () => ctx.dataManager?.layers?.get(DSM_DIFF_LAYER_ID)?.module?.getResults?.() ?? [];

  function closeProbes(own = state) {
    for (const probe of own?.probes?.values() ?? []) probe.tool.close();
    if (own) own.probes = new Map();
  }

  /** Auswahllisten der Eingänge aus dem ersten Schritt, der sie braucht, und der Vorschlag. */
  async function load() {
    const own = state;
    const recipe = own && find(own.recipeId);
    if (!recipe) return;
    const token = (own.token = {});
    own.loading = true;
    present();
    closeProbes(own);
    const frame = frameNow();
    const probes = new Map();
    const holder = { sources: [], clouds: [] };
    try {
      await Promise.all([
        ...[...new Set(recipe.slots.map((slot) => slot.step))].filter((i) => make[recipe.steps[i].tool]).map(async (i) => {
          const probe = hidden(recipe.steps[i], frame);
          probes.set(i, probe);
          await probe.prepare(valuesFor(recipe.steps[i], own.chosen, [], recipe.steps));
        }),
        refreshToolSources(ctx, () => holder, () => {}),
        refreshClouds(ctx, () => holder, () => {}).catch(() => false),
      ]);
    } catch (error) {
      console.warn('[Recipe] lists failed:', error);
    }
    if (state !== own || own.token !== token) {
      for (const probe of probes.values()) probe.tool.close();
      return;
    }
    own.probes = probes;
    own.loading = false;
    const entries = [...holder.sources, ...holder.clouds].map((entry) => ({ id: plainValue(entry.id), asset: entry.asset ?? null }));
    const untouched = recipe.slots.filter((slot) => !own.touched.has(slot.key));
    own.rolled = rollForward(recipe.slots, entries);
    for (const slot of untouched) own.chosen[slot.key] = own.rolled[slot.key] ?? slot.value;
    present();
  }

  const slotOptions = (recipe, slot) => state.probes.get(slot.step)?.view?.fields?.find((field) => field.id === slot.field)?.options?.filter((option) => option.value !== '@clip' && !option.hidden).map((option) => ({ ...option, value: plainValue(option.value) })) ?? [];

  async function run() {
    const own = state;
    const recipe = find(own.recipeId);
    if (!recipe || running) return;
    const job = (running = { recipe, stop: false, current: null, at: 0, status: recipe.steps.map(() => null), instances: [] });
    for (const old of own.instances) old.tool.close();
    own.instances = job.instances;
    own.message = null;
    const prefix = own.prefix.trim() ? `${own.prefix.trim()} · ` : '';
    const chosen = { ...own.chosen };
    const done = [];
    const frame = frameNow();
    present();
    try {
      for (const [i, step] of recipe.steps.entries()) {
        if (job.stop) break;
        if (!make[step.tool]) throw new Error(t('The tool of step {n} does not exist in this version.', { n: i + 1 }));
        job.at = i;
        const instance = hidden(step, frame, prefix);
        job.instances[i] = job.current = instance;
        present();
        const values = valuesFor(step, chosen, done, recipe.steps);
        const lost = values.find(([, value]) => value === null);
        if (lost) throw new Error(t('An input is missing.'));
        await instance.prepare(values);
        // Eingänge, die das Werkzeug nicht annimmt, dürfen nicht still durch andere ersetzt werden.
        const wrong = values.find(([id, value]) => (step.links[id] || step.slots[id]) && instance.view?.fields?.find((field) => field.id === id)?.value !== value);
        if (wrong) throw new Error(t('"{field}" is not available here. Move the map to the area of the recipe or choose another input.', { field: instance.view?.fields?.find((field) => field.id === wrong[0])?.label ?? wrong[0] }));
        if (step.name) instance.tool.field('name', step.tool === 'dsm-diff' ? `${prefix}${step.name}` : step.name);
        const before = new Set(lastDiff().map((entry) => entry.id));
        await instance.run();
        if (step.tool === 'dsm-diff') for (const entry of lastDiff()) if (!before.has(entry.id)) instance.outputs.push({ id: `diff:${entry.id}`, name: entry.name });
        done[i] = instance.outputs;
        job.status[i] = instance.view?.message?.kind === 'warn' ? { kind: 'warn', text: instance.view.message.text } : { kind: 'ok', text: '' };
        present();
      }
      if (own === state) own.message = job.stop ? { kind: 'info', text: t('Cancelled.') } : { kind: 'ok', text: tn(recipe.steps.length, 'Finished: {count} step calculated. The results are in the Contents Pane.', 'Finished: {count} steps calculated. The results are in the Contents Pane.') };
      if (!job.stop) ctx.toast(t('Recipe "{name}" finished.', { name: recipe.name }));
    } catch (error) {
      console.warn('[Recipe] step failed:', error);
      job.status[job.at] = { kind: 'error', text: error?.message || String(error) };
      if (own === state) own.message = { kind: 'error', text: t('Step {n} failed: {error}', { n: formatNumber(job.at + 1), error: error?.message || String(error) }) };
    } finally {
      own.status = job.status;
      running = null;
      if (state !== own) for (const instance of job.instances) instance?.tool.close();
      present();
    }
  }

  // ── Anzeige ──
  const stepItems = (recipe, { edit = false } = {}) =>
    recipe.steps.map((step, i) => {
      const status = running && running.recipe === recipe ? (running.at === i && !running.status[i] ? { kind: 'busy' } : running.status[i]) : edit ? null : state?.status?.[i];
      const word = { busy: t('calculating'), ok: t('done', { context: 'batch' }), warn: t('done', { context: 'batch' }), error: t('failed', { context: 'batch' }) }[status?.kind];
      const from = Object.values(step.links).map((link) => t('step {n}', { n: link.step + 1 }));
      return {
        id: String(i),
        title: `${i + 1} · ${step.label}`,
        subtitle: [word, status?.text, from.length ? t('uses the result of {steps}', { steps: [...new Set(from)].join(', ') }) : ''].filter(Boolean).join(' · '),
        active: status?.kind === 'busy',
        buttons: [...(!edit && state?.instances?.[i]?.view?.actions?.some(({ id }) => id === 'report') ? [{ id: 'stepReport', icon: 'picture_as_pdf', label: t('Save the report as PDF') }] : []), ...(edit ? [{ id: 'removeStep', icon: 'delete', danger: true, label: t('Remove this step') }] : [])],
      };
    });

  function present() {
    const count = recording?.steps.length ?? 0;
    if (!state) {
      ctx.publish(ID, { open: false, icon: 'playlist_play', startLabel: recording ? t('Recording: {n} steps', { n: count }) : t('Record or repeat steps'), recording: Boolean(recording), badge: recording ? count || '●' : 0 });
      return;
    }
    if (recording) {
      ctx.publish(ID, {
        open: true,
        recording: true,
        badge: count || '●',
        note: t('Recording: open other tools and calculate as usual. Every finished calculation becomes a step. Then come back here and save.'),
        fields: [{ id: 'name', type: 'text', maxLength: 60, label: t('Name of the recipe'), value: state.name, placeholder: t('e.g. yearly glacier balance') }],
        message: state.message ?? { kind: 'info', text: count ? t('Next: calculate more steps, or save the recipe.') : t('Next: open a tool and calculate, e.g. a DSM difference.') },
        list: { title: t('Recorded steps'), empty: t('None yet.'), items: stepItems(recording, { edit: true }) },
        actions: [{ id: 'close', label: t('Close') }, { id: 'discard', label: t('Discard') }, { id: 'save', label: t('Save recipe'), primary: true, disabled: !count }],
      });
      return;
    }
    const recipes = store.list();
    const recipe = find(state.recipeId);
    const busy = Boolean(running);
    const missing = recipe?.slots.some((slot) => !slotOptions(recipe, slot).some((option) => option.value === state.chosen[slot.key]));
    const progress = running ? (running.at + (running.current?.view?.progress ?? 0)) / running.recipe.steps.length : null;
    ctx.publish(ID, {
      open: true,
      badge: 0,
      note: t('Records what you calculate and repeats it with other inputs, e.g. next year with the new flight: co-registration, difference, volume and report in one go. Recipes stay in this browser and are saved in the project file.'),
      fields: recipe
        ? [
            { id: 'recipeId', type: 'select', label: t('Recipe'), value: state.recipeId, options: recipes.map((entry) => ({ value: entry.id, label: `${entry.name} (${tn(entry.steps.length, '{count} step', '{count} steps')})` })) },
            ...recipe.slots.map((slot) => {
              const options = slotOptions(recipe, slot);
              const chosen = state.chosen[slot.key];
              const there = options.some((option) => option.value === chosen);
              return {
                id: slot.key,
                type: 'select',
                label: slot.label,
                title: `${t('Input of step {n}', { n: slot.step + 1 })}. ${t('In the recording: {name}', { name: slot.text })}`,
                value: there ? chosen : '',
                options: [...(there ? [] : [{ value: '', label: state.loading ? t('Looking for data in the map view …') : t('Choose …'), hidden: true }]), ...options],
                hint: state.rolled[slot.key] && state.rolled[slot.key] === chosen ? t('Suggested: the newest flight. In the recording: {name}', { name: slot.text }) : there || state.loading ? '' : t('In the recording: {name}', { name: slot.text }),
              };
            }),
            { id: 'prefix', type: 'text', lazy: true, maxLength: 40, label: t('Text in front of every output name'), title: t('E.g. the year, so that the results of several runs can be told apart.'), value: state.prefix, placeholder: t('none', { context: 'batch' }) },
          ]
        : [],
      busy,
      progress,
      message: state.message ?? (recipe ? (missing && !state.loading ? { kind: 'info', text: t('Next: choose the missing inputs. Is the map at the right place?') } : null) : { kind: 'info', text: t('Next: start a recording and calculate as usual.') }),
      list: recipe ? { title: t('Steps'), empty: '', items: stepItems(recipe) } : undefined,
      actions: [
        { id: 'close', label: t('Close') },
        ...(busy ? [{ id: 'cancel', label: t('Cancel') }] : [
          { id: 'record', label: t('New recording'), icon: 'fiber_manual_record', primary: !recipe },
          ...(recipe ? [{ id: 'delete', label: t('Delete recipe'), icon: 'delete' }] : []),
          ...(recipe?.bbox ? [{ id: 'zoom', label: t('Zoom to its area'), icon: 'zoom_in_map' }] : []),
        ]),
        ...(recipe ? [{ id: 'run', label: t('Run recipe'), primary: true, disabled: busy || state.loading || missing }] : []),
      ],
    });
  }

  function choose(id) {
    closeProbes();
    for (const instance of state.instances) instance?.tool.close();
    const recipe = find(id) ?? store.list()[0] ?? null;
    Object.assign(state, { recipeId: recipe?.id ?? '', chosen: Object.fromEntries((recipe?.slots ?? []).map((slot) => [slot.key, slot.value])), touched: new Set(), rolled: {}, status: null, instances: [], message: null });
    present();
    return load();
  }

  const tool = {
    id: ID,
    usesLayers: false,
    present,
    refresh: () => (state && !recording && !running ? load() : undefined),
    get isOpen() {
      return Boolean(state);
    },
    open() {
      if (state) return undefined;
      state = { recipeId: '', chosen: {}, touched: new Set(), rolled: {}, probes: new Map(), instances: [], status: null, name: '', prefix: '', message: null, loading: false, token: null };
      if (recording) return present();
      return choose('');
    },
    close() {
      const own = state;
      closeProbes(own);
      if (!running) for (const instance of own?.instances ?? []) instance?.tool.close();
      else {
        running.stop = true;
        running.current?.tool.action('cancel');
      }
      state = null;
      present();
    },
    field(id, value) {
      if (!state || running) return undefined;
      if (id === 'recipeId') return choose(value);
      if (id === 'name') state.name = String(value).slice(0, 60);
      else if (id === 'prefix') state.prefix = String(value).slice(0, 40);
      else if (id in state.chosen) {
        state.chosen[id] = value;
        state.touched.add(id);
        state.message = null;
      }
      present();
      return undefined;
    },
    action(id, payload) {
      if (id === 'close') return tool.close();
      if (!state) return undefined;
      if (id === 'run') return run();
      if (id === 'cancel' && running) {
        running.stop = true;
        running.current?.tool.action('cancel');
      } else if (id === 'record' && !running) {
        closeProbes();
        recording = { steps: [], slots: [] };
        Object.assign(state, { message: null, name: '' });
      } else if (id === 'discard') {
        recording = null;
        return choose('');
      } else if (id === 'removeStep' && recording) recording = withoutStep(recording, Number(payload));
      else if (id === 'save' && recording?.steps.length) {
        const recipe = { id: newId(), name: state.name.trim() || recording.steps.map((step) => step.label).slice(0, 3).join(' → '), created: new Date().toISOString(), bbox: ctx.area()?.wgs84 ?? null, ...recording };
        store.save([recipe, ...store.list()]);
        recording = null;
        ctx.toast(t('Recipe "{name}" saved.', { name: recipe.name }));
        return choose(recipe.id);
      } else if (id === 'delete' && !running) {
        store.save(store.list().filter((recipe) => recipe.id !== state.recipeId));
        return choose('');
      } else if (id === 'zoom') ctx.flyToBbox(find(state.recipeId).bbox);
      else if (id === 'stepReport') state.instances[Number(payload)]?.tool.action('reportPdf');
      present();
      return undefined;
    },
    destroy: () => tool.close(),
  };

  return {
    tool,
    contextFor,
    around,
    recordDiff,
    get recording() {
      return Boolean(recording);
    },
    /** Für die Projektdatei. */
    snapshot: () => store.list(),
    /** Aus einer Projektdatei dazunehmen; gleiche Rezepte bleiben einmal. */
    restore(list) {
      const have = new Set(store.list().map((recipe) => recipe.id));
      const added = (Array.isArray(list) ? list : []).filter((recipe) => validRecipe(recipe) && !have.has(recipe.id));
      if (added.length) store.save([...added, ...store.list()]);
      if (state && !recording) void choose(state.recipeId);
    },
  };
}
