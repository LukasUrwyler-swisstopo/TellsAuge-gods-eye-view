import * as Cesium from 'cesium';
import { localPositions } from './splatLayer.js';
import { shownEdges, wireColorsOf } from './wireLayer.js';

/**
 * @file Zeichnet ein Drahtmodell auf dem Globus: jede Kante als Linie im Raum mit
 * fester Breite am Bildschirm. Ein Drahtmodell ist durchsichtig: Kanten, die
 * hinter dem Gelände der Karte liegen, erscheinen schwächer (zwei Durchgänge
 * mit umgekehrter Tiefenprüfung), wie verdeckte Kanten im CAD.
 * @module gisTools/wireScene
 */

const VERTEX = `
in vec2 corner; // x: Ende (0, 1), y: Seite (−1, 1)
in vec3 start;
in vec3 end;
in vec4 colorA;
in vec4 colorB;
uniform float u_width;
uniform float u_front;
out vec4 v_color;
out float v_side;
// Auf dem Sehstrahl etwas zur Kamera: gleiches Bild, aber vor der Karte.
vec3 forward(vec3 eye) { return eye * (1.0 - min(0.5, u_front / max(length(eye), 1.0))); }
void main() {
  vec3 a = forward((czm_modelView * vec4(start, 1.0)).xyz);
  vec3 b = forward((czm_modelView * vec4(end, 1.0)).xyz);
  float near = -max(0.1, czm_currentFrustum.x);
  v_color = vec4(0.0);
  v_side = 0.0;
  if (a.z > near && b.z > near) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // Was hinter der Kamera liegt, an der Nahebene abschneiden.
  if (a.z > near) a = mix(a, b, (near - a.z) / (b.z - a.z));
  else if (b.z > near) b = mix(b, a, (near - b.z) / (a.z - b.z));
  vec4 pa = czm_projection * vec4(a, 1.0);
  vec4 pb = czm_projection * vec4(b, 1.0);
  vec2 way = (pb.xy / pb.w - pa.xy / pa.w) * 0.5 * czm_viewport.zw;
  float pixels = length(way);
  vec2 along = pixels > 1e-4 ? way / pixels : vec2(1.0, 0.0);
  float half_ = 0.5 * u_width * czm_pixelRatio + 0.7;
  vec4 p = corner.x < 0.5 ? pa : pb;
  p.xy += vec2(-along.y, along.x) * corner.y * half_ / (0.5 * czm_viewport.zw) * p.w;
  gl_Position = p;
  v_side = corner.y * half_;
  // Dicht an dicht (Übersicht) schwächer, sonst wird das Netz zur Fläche.
  v_color = vec4(mix(colorA.rgb, colorB.rgb, corner.x), clamp(pixels / (7.0 * czm_pixelRatio), 0.12, 1.0));
}`;

const FRAGMENT = `
in vec4 v_color;
in float v_side;
uniform float u_width;
uniform float u_opacity;
uniform float u_split;
void main() {
  // Swipe: nur die eigene Seite der Trennlinie (geoprocessing/swipeSides.js).
  if (u_split > 1.5 || u_split * (gl_FragCoord.x - czm_splitPosition) < 0.0) discard;
  // Weicher Rand der Linie (Kantenglättung).
  float cover = clamp(0.5 * u_width * czm_pixelRatio + 0.5 - abs(v_side), 0.0, 1.0);
  float alpha = v_color.a * cover * u_opacity;
  if (alpha < 0.004) discard;
  out_FragColor = vec4(czm_gammaCorrect(v_color.rgb), alpha);
}`;

/** @param {{scene: object, entry: object, split?: () => number}} options wie `createSplatScene` */
export function createWireScene({ scene, entry, split = () => 0 }) {
  const { model, place } = entry;
  const modelMatrix = Cesium.Matrix4.fromArray(place.matrix);
  const edges = model.bend.length;
  let gpu = null;
  let failed = false;
  let destroyed = false;
  let drawn = 0;

  function build(context) {
    const { Buffer, BufferUsage, ComponentDatatype, DepthFunction, DrawCommand, IndexDatatype, Pass, PrimitiveType, RenderState, ShaderProgram, VertexArray } = Cesium;
    if (!context.webgl2) throw new Error('WebGL 2 is required');
    const owned = [];
    const keep = (thing) => {
      owned.push(thing);
      return thing;
    };
    try {
      const nodes = localPositions(model, place);
      const lines = new Float32Array(edges * 6);
      for (let i = 0; i < model.ends.length; i += 1) {
        const n = model.ends[i] * 3;
        lines[i * 3] = nodes[n];
        lines[i * 3 + 1] = nodes[n + 1];
        lines[i * 3 + 2] = nodes[n + 2];
      }
      const sphere = Cesium.BoundingSphere.fromVertices(nodes);
      Cesium.BoundingSphere.transform(sphere, modelMatrix, sphere);
      sphere.radius += 50;
      const buffer = (typedArray, usage = BufferUsage.STATIC_DRAW) => Buffer.createVertexBuffer({ context, typedArray, usage });
      const colors = wireColorsOf(entry);
      const lineBuffer = buffer(lines);
      const colorBuffer = buffer(colors, BufferUsage.DYNAMIC_DRAW);
      const part = (index, vertexBuffer, componentsPerAttribute, componentDatatype, offsetInBytes, strideInBytes, normalize) => ({ index, vertexBuffer, componentsPerAttribute, componentDatatype, normalize, offsetInBytes, strideInBytes, instanceDivisor: 1 });
      const vertexArray = keep(
        new VertexArray({
          context,
          attributes: [
            { index: 0, vertexBuffer: buffer(new Float32Array([0, -1, 1, -1, 1, 1, 0, 1])), componentsPerAttribute: 2, componentDatatype: ComponentDatatype.FLOAT },
            part(1, lineBuffer, 3, ComponentDatatype.FLOAT, 0, 24, false),
            part(2, lineBuffer, 3, ComponentDatatype.FLOAT, 12, 24, false),
            part(3, colorBuffer, 4, ComponentDatatype.UNSIGNED_BYTE, 0, 8, true),
            part(4, colorBuffer, 4, ComponentDatatype.UNSIGNED_BYTE, 4, 8, true),
          ],
          indexBuffer: Buffer.createIndexBuffer({ context, typedArray: new Uint16Array([0, 1, 2, 0, 2, 3]), usage: BufferUsage.STATIC_DRAW, indexDatatype: IndexDatatype.UNSIGNED_SHORT }),
        }),
      );
      const shaderProgram = keep(ShaderProgram.fromCache({ context, vertexShaderSource: VERTEX, fragmentShaderSource: FRAGMENT, attributeLocations: { corner: 0, start: 1, end: 2, colorA: 3, colorB: 4 } }));
      // Jetzt übersetzen: Ein Fehler hier hält die Szene nicht an.
      void shaderProgram.allUniforms;
      const command = (func, opacity) =>
        new DrawCommand({
          boundingVolume: sphere,
          modelMatrix,
          primitiveType: PrimitiveType.TRIANGLES,
          owner: api,
          vertexArray,
          shaderProgram,
          renderState: RenderState.fromCache({ depthTest: { enabled: true, func }, depthMask: false, cull: { enabled: false }, blending: Cesium.BlendingState.ALPHA_BLEND }),
          // Nach allen Flächen der Karte, damit deren Tiefe schon feststeht.
          pass: Pass.OPAQUE,
          instanceCount: edges,
          uniformMap: { u_width: () => entry.symbology.width, u_front: () => entry.symbology.front, u_opacity: opacity, u_split: split },
        });
      return { owned, colorBuffer, colors, hidden: command(DepthFunction.GREATER, () => entry.opacity * entry.symbology.hidden), front: command(DepthFunction.LESS_OR_EQUAL, () => entry.opacity) };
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
        const colors = wireColorsOf(entry);
        if (gpu.colors !== colors) {
          gpu.colorBuffer.copyFromArrayView(colors);
          gpu.colors = colors;
        }
      } catch (error) {
        failed = true;
        console.warn('[Wireframe] not available:', error);
        return;
      }
      drawn = shownEdges(entry);
      if (!drawn) return;
      gpu.hidden.instanceCount = drawn;
      gpu.front.instanceCount = drawn;
      if (entry.symbology.hidden > 0) frameState.commandList.push(gpu.hidden);
      frameState.commandList.push(gpu.front);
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
  return {
    get failed() {
      return failed;
    },
    get drawn() {
      return drawn;
    },
    remove() {
      if (!scene.isDestroyed?.()) scene.primitives.remove(api);
      else api.destroy();
    },
  };
}
