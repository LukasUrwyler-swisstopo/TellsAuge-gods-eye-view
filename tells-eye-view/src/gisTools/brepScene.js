import * as Cesium from 'cesium';
import { brepColorsOf } from './brepLayer.js';
import { SUN, localPositions } from './splatLayer.js';
import { createWireScene } from './wireScene.js';

/**
 * @file Zeichnet ein BRep auf dem Globus: deckende, ebene Flächen (verdeckte
 * fallen durch die Tiefenprüfung weg) und darüber die Kanten als Linien
 * (wireScene.js).
 * @module gisTools/brepScene
 */

const VERTEX = `
in vec3 place;
in vec3 normal;
in vec4 color;
uniform float u_relief;
uniform vec3 u_sun;
out vec3 v_eye;
out vec3 v_color;
void main() {
  vec4 eye = czm_modelView * vec4(place, 1.0);
  v_eye = eye.xyz;
  // Licht aus Nordwesten; Wände und Unterseiten bleiben erkennbar.
  float sun = clamp(dot(normal, u_sun) / u_sun.z, -0.4, 1.35);
  v_color = color.rgb * (1.0 + u_relief * 0.8 * (sun - 1.0) * (sun < 1.0 ? 0.75 : 1.0));
  gl_Position = czm_projection * eye;
}`;

const FRAGMENT = `
in vec3 v_eye;
in vec3 v_color;
uniform float u_front;
uniform float u_opacity;
uniform float u_split;
void main() {
  // Swipe: nur die eigene Seite der Trennlinie (geoprocessing/swipeSides.js).
  if (u_split > 1.5 || u_split * (gl_FragCoord.x - czm_splitPosition) < 0.0) discard;
  // Transparenz als feines Raster: braucht keine Reihenfolge.
  if (fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) >= u_opacity) discard;
  // Etwas vor die Karte rücken: Gelände und Google 3D weichen einige Meter ab.
  float depth = max(-v_eye.z - u_front, czm_currentFrustum.x * 1.0001);
#ifdef LOG_DEPTH
  czm_writeLogDepth(depth - czm_currentFrustum.x + 1.0);
#else
  vec4 clip = czm_projection * vec4(0.0, 0.0, -depth, 1.0);
  gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
#endif
  out_FragColor = vec4(czm_gammaCorrect(clamp(v_color, 0.0, 1.0)), 1.0);
}`;

/** @param {{scene: object, entry: object, split?: () => number}} options wie `createSplatScene` */
export function createBrepScene({ scene, entry, split = () => 0 }) {
  const { model, place } = entry;
  const modelMatrix = Cesium.Matrix4.fromArray(place.matrix);
  const sun = Cesium.Cartesian3.fromArray(SUN);
  let gpu = null;
  let failed = false;
  let destroyed = false;
  let drawn = 0;

  function build(context) {
    const { Buffer, BufferUsage, ComponentDatatype, DepthFunction, DrawCommand, Pass, PrimitiveType, RenderState, ShaderProgram, VertexArray } = Cesium;
    const owned = [];
    const keep = (thing) => {
      owned.push(thing);
      return thing;
    };
    try {
      const nodes = localPositions(model, place);
      const count = model.tri.length;
      const [places, normals] = [new Float32Array(count * 3), new Float32Array(count * 3)];
      for (let i = 0; i < count; i += 1)
        for (let k = 0; k < 3; k += 1) {
          places[i * 3 + k] = nodes[model.tri[i] * 3 + k];
          normals[i * 3 + k] = model.normals[model.triFace[Math.floor(i / 3)] * 3 + k];
        }
      const sphere = Cesium.BoundingSphere.fromVertices(nodes);
      Cesium.BoundingSphere.transform(sphere, modelMatrix, sphere);
      sphere.radius += 50;
      const colors = brepColorsOf(entry);
      const buffer = (typedArray, usage = BufferUsage.STATIC_DRAW) => Buffer.createVertexBuffer({ context, typedArray, usage });
      const colorBuffer = buffer(colors, BufferUsage.DYNAMIC_DRAW);
      const vertexArray = keep(
        new VertexArray({
          context,
          attributes: [
            { index: 0, vertexBuffer: buffer(places), componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT },
            { index: 1, vertexBuffer: buffer(normals), componentsPerAttribute: 3, componentDatatype: ComponentDatatype.FLOAT },
            { index: 2, vertexBuffer: colorBuffer, componentsPerAttribute: 4, componentDatatype: ComponentDatatype.UNSIGNED_BYTE, normalize: true },
          ],
        }),
      );
      const shaderProgram = keep(ShaderProgram.fromCache({ context, vertexShaderSource: VERTEX, fragmentShaderSource: FRAGMENT, attributeLocations: { place: 0, normal: 1, color: 2 } }));
      // Jetzt übersetzen: Ein Fehler hier hält die Szene nicht an.
      void shaderProgram.allUniforms;
      const command = new DrawCommand({
        boundingVolume: sphere,
        modelMatrix,
        primitiveType: PrimitiveType.TRIANGLES,
        owner: api,
        vertexArray,
        count,
        shaderProgram,
        renderState: RenderState.fromCache({ depthTest: { enabled: true, func: DepthFunction.LESS_OR_EQUAL }, depthMask: true, cull: { enabled: false }, stencilTest: Cesium.StencilConstants.setCesium3DTileBit(), stencilMask: Cesium.StencilConstants.CESIUM_3D_TILE_MASK }),
        pass: Pass.CESIUM_3D_TILE,
        uniformMap: { u_relief: () => entry.symbology.relief, u_sun: () => sun, u_front: () => entry.symbology.front, u_opacity: () => entry.opacity, u_split: split },
      });
      return { owned, colorBuffer, colors, command };
    } catch (error) {
      for (const thing of owned) if (!thing.isDestroyed?.()) thing.destroy();
      throw error;
    }
  }

  const api = {
    /** Cesium-Primitive. */
    update(frameState) {
      if (failed || !entry.visible || frameState.mode !== Cesium.SceneMode.SCENE3D || !frameState.passes.render) return;
      try {
        gpu ??= build(frameState.context);
        const colors = brepColorsOf(entry);
        if (gpu.colors !== colors) {
          gpu.colorBuffer.copyFromArrayView(colors);
          gpu.colors = colors;
        }
      } catch (error) {
        failed = true;
        console.warn('[BRep] not available:', error);
        return;
      }
      drawn = model.kinds.length;
      frameState.commandList.push(gpu.command);
    },
    isDestroyed: () => destroyed,
    destroy() {
      if (destroyed) return undefined;
      destroyed = true;
      for (const thing of gpu?.owned ?? []) if (!thing.isDestroyed?.()) thing.destroy();
      gpu = null;
      return undefined;
    },
  };
  scene.primitives.add(api);

  // Die Kanten zeichnet das Kantenmodell, knapp vor den Flächen und ohne verdeckte.
  const lines = createWireScene({
    scene,
    split,
    entry: {
      model: { ...model, bend: new Uint8Array(model.ends.length / 2).fill(255) },
      place,
      range: [0, 1],
      ramp: 'height',
      invert: false,
      get visible() {
        return entry.visible && entry.symbology.edges;
      },
      get opacity() {
        return entry.opacity;
      },
      get symbology() {
        const { edgeColor, width, front } = entry.symbology;
        return { colors: 'single', color: edgeColor, width, bend: 0, hidden: 0, front: front + 0.4 };
      },
    },
  });
  return {
    get failed() {
      return failed || lines.failed;
    },
    get drawn() {
      return drawn;
    },
    remove() {
      lines.remove();
      if (!scene.isDestroyed?.()) scene.primitives.remove(api);
      else api.destroy();
    },
  };
}
