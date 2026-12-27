import { initFirstRunExperience } from '../firstRunExperience.js';

/**
 * Die Startansicht (Tell’s Auge, firstRunExperience.js) hinter der
 * Ladeanzeige herstellen – swisstopo 3D am Aletschgletscher – und die
 * Ladeanzeige erst ausblenden, wenn die Ansicht geladen ist (`waitForView`,
 * app/startViewReady.js) oder das Intro sie mit seinen Zeichen zudeckt: `land`
 * (app/loaderIntro.js) bekommt das Versprechen "geladen" und meldet true, wenn
 * es gelandet ist. So sieht man nie das grobe, bläuliche Modell während des
 * Ladens, wartet aber nicht vor der Weltkugel. Spätestens nach `maxWaitMs` geht es trotzdem weiter (z.B. ohne Netz).
 * `onHidden(loaded)` folgt, wenn sie ganz ausgeblendet ist (`fadeMs`, die Überblendung
 * in controls.css dauert 0.8 s). Nach dem Intro verschwindet sie sofort (Klasse
 * `is-landed`); `onHidden` folgt dann nach `landedMs`.
 */
export function startApplicationChrome({
  loadingScreen,
  styleManager,
  dataManager,
  signal,
  initializeWelcome = initFirstRunExperience,
  initializeSettings,
  land = null,
  waitForView = null,
  onHidden = null,
  maxWaitMs = 60000,
  fadeMs = 1000,
  landedMs = 600,
}) {
  let disposed = false;
  let fadeTimer = null;
  let firstRun;
  let resolveDelay;
  let resolveMax;
  const minimumDelay = new Promise((resolve) => {
    resolveDelay = resolve;
  });
  const delayTimer = setTimeout(resolveDelay, 1000);
  let maxTimer = null;
  void Promise.all([styleManager.initialRestorePromise, minimumDelay])
    .catch(() => {
      /* Restoration reports its own outcome through the controls. */
    })
    .then(async () => {
      if (disposed || signal.aborted) return;
      // Startansicht hinter der Ladeanzeige herstellen.
      firstRun = initializeWelcome?.({ styleManager, dataManager });
      const ready = Promise.resolve(firstRun?.ready)
        .catch(() => null)
        .then(() => (disposed || signal.aborted ? null : waitForView?.()))
        .catch(() => null);
      const limit = new Promise((resolve) => {
        resolveMax = resolve;
        maxTimer = setTimeout(resolve, maxWaitMs);
      });
      const loaded = Promise.race([ready, limit]).then(() => clearTimeout(maxTimer));
      try {
        // Das Intro landet schon während des Ladens; ohne Intro warten.
        if (!(await land?.(loaded))) await loaded;
      } catch (error) {
        console.warn('[Start] intro:', error);
        await loaded;
      }
      if (disposed || signal.aborted) return;
      loadingScreen.classList.add('hidden');
      fadeTimer = setTimeout(() => {
        if (disposed || signal.aborted) return;
        try {
          onHidden?.(loaded);
        } catch (error) {
          console.warn('[Start] after hiding the loading screen:', error);
        }
      }, loadingScreen.classList.contains?.('is-landed') ? landedMs : fadeMs);
    });
  const keySetup = Promise.resolve(
    signal.aborted ? null : initializeSettings?.({ signal }),
  );
  // Own the pending initializer too; it must not reveal a dialog after abort.
  void keySetup.catch(() =>
    console.error('Provider settings initialization failed'),
  );
  return async () => {
    disposed = true;
    clearTimeout(delayTimer);
    clearTimeout(maxTimer);
    clearTimeout(fadeTimer);
    resolveDelay();
    resolveMax?.();
    firstRun?.destroy();
    (await keySetup.catch(() => null))?.destroy();
  };
}
