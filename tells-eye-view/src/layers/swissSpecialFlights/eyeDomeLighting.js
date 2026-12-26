import * as Cesium from 'cesium';

/**
 * @file Schattierung der Punktwolken wie in Potree und im COPC-Viewer des
 * STAC-Monitors: Eye-Dome-Lighting (EDL, Boucheny 2009, "Interactive
 * scientific visualization of large datasets"): je Punktpixel wird die
 * logarithmische Tiefe mit 8 Nachbarn im Abstand `radius` verglichen; liegt
 * ein Nachbarpunkt näher, wird das Pixel dunkler (exp(−300 · Stärke ·
 * mittlere Differenz)). Nur Punktpixel zählen, als Pixel und als Nachbarn:
 * Cesium schreibt anwählbare Objekte ins ID-Bild (`czm_idTexture`, bereit
 * mit einer leeren Auswahl `selected = []`), das Gelände nicht. So bleibt das
 * Gelände in den Lücken unverändert und erzeugt keine dunklen Streifen. Eine Cesium-
 * Nachbearbeitung; aktiv, solange eine Punktwolke mit EDL > 0 eingeschaltet
 * ist (settings/activeLayerSettings.js). Die Tiefe kommt unverändert aus dem
 * logarithmischen Tiefenpuffer (sonst entstehen Stufen und Linien).
 * @module layers/swissSpecialFlights/eyeDomeLighting
 */

const SHADER = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform float strength;
uniform float radius;
in vec2 v_textureCoordinates;

// log2 des Abstands zur Kamera, wie im COPC-Viewer (log2(Sichtdistanz)).
float logDepth(vec2 uv) {
  float z = texture(depthTexture, uv).r;
  if (z >= 1.0) return -1.0;
#ifdef LOG_DEPTH
  // Direkt aus der logarithmischen Tiefe (24 Bit, bei 3 km mm-genau) =
  // log2(Abstand ab Near + 1). Der Umweg über die perspektivische Tiefe
  // (czm_readDepth) löst bei 3 km nur ~0.5 m auf: Die Tiefe wird stufig,
  // und EDL zeichnet jede Stufe als dunkle, höhenlinienartige Linie.
  return z * czm_log2FarDepthFromNearPlusOne;
#else
  vec2 xy = 2.0 * uv - vec2(1.0);
  vec4 posEC = czm_inverseProjection * vec4(xy, 2.0 * z - 1.0, 1.0);
  posEC = posEC / posEC.w;
  return log2(max(1.0, -posEC.z));
#endif
}

// czm_idTexture deklariert Cesium (Stufe mit Auswahl); 0 = nichts Anwählbares.
bool isPoint(vec2 uv) {
  return any(notEqual(texture(czm_idTexture, uv), vec4(0.0)));
}

void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  if (!isPoint(v_textureCoordinates)) {
    out_FragColor = vec4(color.rgb, 1.0);
    return;
  }
  float d0 = logDepth(v_textureCoordinates);
  if (d0 < 0.0) {
    out_FragColor = vec4(color.rgb, 1.0);
    return;
  }
  vec2 stepUv = radius / czm_viewport.zw;
  float response = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.78539816;
    vec2 q = v_textureCoordinates + vec2(cos(a), sin(a)) * stepUv;
    if (!isPoint(q)) continue;
    float dn = logDepth(q);
    if (dn >= 0.0) response += max(0.0, d0 - dn);
  }
  float shade = exp(-response / 8.0 * 300.0 * strength);
  out_FragColor = vec4(color.rgb * shade, 1.0);
}`;

/**
 * @param {object} viewer Cesium-Viewer
 * @returns {{set: (strength: number, radius?: number) => void, destroy: () => void}}
 */
/** Regler 1 = Vorgabe des COPC-Viewers im STAC-Monitor (Stärke 0.6, Radius 1.4). */
const VIEWER_STRENGTH = 0.6;

export function createEyeDomeLighting(viewer) {
  let stage = null;
  const uniforms = { strength: 1, radius: 1.4 };
  function remove() {
    if (!stage) return;
    try {
      viewer?.scene?.postProcessStages?.remove(stage);
    } catch {
      /* Szene schon weg */
    }
    stage = null;
  }
  return {
    set(strength, radius = 1.4) {
      const value = Number(strength) || 0;
      if (value <= 0) {
        remove();
        viewer?.scene?.requestRender?.();
        return;
      }
      uniforms.strength = value * VIEWER_STRENGTH;
      uniforms.radius = radius;
      if (!stage && viewer?.scene?.postProcessStages) {
        try {
          stage = viewer.scene.postProcessStages.add(
            new Cesium.PostProcessStage({
              name: 'gev_point_cloud_edl',
              fragmentShader: SHADER,
              // Als Funktionen: Cesium liest sie je Bild, die Regler wirken sofort.
              uniforms: { strength: () => uniforms.strength, radius: () => uniforms.radius },
            }),
          );
          // Leere Auswahl: Cesium rendert dafür das ID-Bild und stellt es bereit.
          stage.selected = [];
        } catch (error) {
          console.warn('[PointCloud] EDL not available:', error);
          stage = null;
        }
      }
      viewer?.scene?.requestRender?.();
    },
    destroy: remove,
  };
}
