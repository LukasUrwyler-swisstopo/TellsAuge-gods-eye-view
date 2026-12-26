const clean = (value) => String(value || '').trim();

/**
 * Decide which map provider can deliver the best startup experience.
 * @param {{googleApiKey?: string, cesiumToken?: string}} credentials
 * @returns {'google-direct'|'google-ion'|'osm'}
 */
export function selectMapStartupRoute({
  googleApiKey = '',
  cesiumToken = '',
} = {}) {
  if (clean(googleApiKey)) return 'google-direct';
  if (clean(cesiumToken)) return 'google-ion';
  return 'osm';
}

/**
 * Wartezeiten (ms) vor neuen Versuchen, wenn Google 3D gedrosselt wird
 * (HTTP 429). Über Cesium ion kommt Google 3D aus einem Google-Projekt, das
 * sich alle ion-Nutzer teilen; dessen Kontingent "3D Tiles root requests per
 * minute" ist zeitweise ausgeschöpft (gemessen 2026-12-01, abends auch über
 * eine Minute lang). Kurze Spitzen überbrücken die Wartezeiten (zusammen 30 s);
 * bei Dauerlast geht der Start danach ohne Google 3D weiter, statt eine
 * Minute zu hängen. Abhilfe dafür: ein eigener GOOGLE_MAPS_API_KEY (eigenes
 * Kontingent, Weg 'google-direct').
 */
export const RATE_LIMIT_RETRY_MS = Object.freeze([2000, 4000, 8000, 16000]);

/** Gedrosselt (HTTP 429 / RESOURCE_EXHAUSTED) statt abgelehnt oder kaputt? */
export function isRateLimitError(error) {
  if (error?.statusCode === 429) return true;
  const text = String(error?.message ?? error ?? '');
  return /\b429\b|RESOURCE_EXHAUSTED|quota exceeded/i.test(text);
}

/** Warten, abbrechbar über `signal` (dann mit dessen Grund verworfen). */
function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * Load Google Photorealistic 3D Tiles through direct Google access when
 * configured, otherwise through Cesium ion's hosted Google asset. Direct
 * access uses a browser key, or else short-lived tokens from the app's
 * server (see googleTokens.js). If direct access fails and an ion token is
 * available, ion is the recovery path.
 *
 * Gedrosselte Wege (HTTP 429) werden nach `retryDelaysMs` erneut versucht,
 * bevor der Start ohne Google 3D weitergeht; `onRetry` meldet jede Pause.
 *
 * @param {object} Cesium
 * @param {{googleApiKey?: string, cesiumToken?: string, googleTokens?: {token: Function}|null,
 *   retryDelaysMs?: ReadonlyArray<number>, onRetry?: (info: {attempt: number, delayMs: number, error: Error}) => void,
 *   signal?: AbortSignal, wait?: (ms: number, signal?: AbortSignal) => Promise<void>}} credentials
 * @returns {Promise<{tileset: object|null, route: 'google-direct'|'google-token'|'google-ion'|'osm', errors: Error[]}>}
 */
export async function loadPhotorealisticTileset(
  Cesium,
  {
    googleApiKey = '',
    cesiumToken = '',
    googleTokens = null,
    retryDelaysMs = RATE_LIMIT_RETRY_MS,
    onRetry = null,
    signal = null,
    wait = abortableDelay,
  } = {},
) {
  const googleKey = clean(googleApiKey);
  const ionToken = clean(cesiumToken);
  const errors = [];

  const attempts = [];
  if (googleKey)
    attempts.push({
      route: 'google-direct',
      create: () => createGoogleDirectTileset(Cesium, googleKey),
    });
  else if (googleTokens)
    attempts.push({
      route: 'google-token',
      create: () => createGoogleTokenTileset(Cesium, googleTokens),
    });
  if (ionToken)
    attempts.push({
      route: 'google-ion',
      create: () => createGoogleIonTileset(Cesium, ionToken),
    });

  let pending = attempts;
  for (let round = 0; pending.length; round += 1) {
    /** Die Wege dieser Runde, die gedrosselt wurden: nur sie kommen wieder. */
    const limited = [];
    for (const attempt of pending) {
      try {
        const tileset = await attempt.create();
        return { tileset, route: attempt.route, errors };
      } catch (error) {
        if (isRateLimitError(error)) limited.push(attempt);
        errors.push(error instanceof Error ? error : new Error(String(error)));
      }
    }
    const delayMs = retryDelaysMs?.[round];
    if (!limited.length || !(delayMs >= 0) || signal?.aborted) break;
    try {
      onRetry?.({ attempt: round + 1, delayMs, error: errors.at(-1) });
    } catch (error) {
      console.warn('[Init] Google 3D retry notice failed:', error);
    }
    try {
      await wait(delayMs, signal);
    } catch {
      break; // abgebrochen
    }
    pending = limited;
  }

  return { tileset: null, route: 'osm', errors };
}

/** Pass credentials to the source instead of changing SDK-wide defaults. */
export function createGoogleDirectTileset(Cesium, key) {
  key = clean(key);
  if (!key) throw new Error('Google 3D requires an explicit browser key');
  // Tiles keep drawing their own texture while draped weather loads.
  return Cesium.createGooglePhotorealistic3DTileset(
    { key, onlyUsingWithGoogleGeocoder: true },
    { asynchronouslyLoadImagery: true },
  );
}

/**
 * Google 3D with short-lived tokens instead of a key. Every tile request
 * carries the token as a header; a tile refused for an expired token gets
 * the renewed one and is tried once more.
 */
export async function createGoogleTokenTileset(Cesium, tokens) {
  const token = await tokens.token();
  if (!token) throw new Error('Google 3D tokens are not offered');
  const credit = Cesium.GoogleMaps.getDefaultCredit?.();
  const resource = new Cesium.Resource({
    url: `${Cesium.GoogleMaps.mapTilesApiEndpoint}v1/3dtiles/root.json`,
    headers: { Authorization: `Bearer ${token}` },
    credits: credit ? [credit] : undefined,
    retryAttempts: 1,
    async retryCallback(failed, error) {
      if (![401, 403].includes(error?.statusCode)) return false;
      const used = failed.headers.Authorization?.replace(/^Bearer /, '');
      const renewed = await tokens.token({ replacing: used });
      if (!renewed || renewed === used) return false;
      failed.headers.Authorization = `Bearer ${renewed}`;
      return true;
    },
  });
  // The settings Cesium's Google helper applies to the key route.
  return Cesium.Cesium3DTileset.fromUrl(resource, {
    cacheBytes: 1536 * 1024 * 1024,
    maximumCacheOverflowBytes: 1024 * 1024 * 1024,
    enableCollision: true,
    // Tiles keep drawing their own texture while draped weather loads.
    asynchronouslyLoadImagery: true,
  });
}

export async function createGoogleIonTileset(
  Cesium,
  accessToken,
  { signal } = {},
) {
  accessToken = clean(accessToken);
  if (!accessToken)
    throw new Error('Google 3D through ion requires an explicit token');
  signal?.throwIfAborted();
  const resource = await Cesium.IonResource.fromAssetId(2275207, {
    accessToken,
  });
  signal?.throwIfAborted();
  // Match the installed SDK's Google helper rendering/cache defaults.
  return Cesium.Cesium3DTileset.fromUrl(resource, {
    cacheBytes: 1536 * 1024 * 1024,
    maximumCacheOverflowBytes: 1024 * 1024 * 1024,
    enableCollision: true,
    // Tiles keep drawing their own texture while draped weather loads.
    asynchronouslyLoadImagery: true,
  });
}
