import type { CustomLayerInterface, MapLibreMap } from 'maplibre-gl';
import type { LngLat } from '../core/types';
import { createContext2D } from './canvas';
import { assertGlClean, clearGlErrors, linkProgram } from './glGuard';
import type { TipPatch } from './liveTip';
import { facesLeft, renderVehicleIcon, type DrawableVehicle } from './vehicleIcons';

/** Corners of a quad from the vertex index, as a triangle strip: (0,0) (1,0) (0,1) (1,1). */
const CORNER = 'vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));';
/** Container CSS pixels to clip space. */
const TO_CLIP = 'gl_Position = vec4(position.x / u_viewport.x * 2.0 - 1.0, 1.0 - position.y / u_viewport.y * 2.0, 0.0, 1.0);';

const SPRITE_VERTEX_SHADER = `#version 300 es
uniform vec2 u_viewport;
uniform vec2 u_center;
uniform vec2 u_right;
uniform bool u_flip;
out vec2 v_uv;
void main() {
  ${CORNER}
  vec2 down = vec2(-u_right.y, u_right.x);
  vec2 position = u_center + u_right * (corner.x * 2.0 - 1.0) + down * (corner.y * 2.0 - 1.0);
  v_uv = vec2(u_flip ? 1.0 - corner.x : corner.x, corner.y);
  ${TO_CLIP}
}`;

const SPRITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  fragColor = texture(u_texture, v_uv);
}`;

const LINE_VERTEX_SHADER = `#version 300 es
uniform vec2 u_viewport;
uniform float u_half_width;
uniform float u_feather;
in vec4 a_segment;
out vec2 v_local;
out float v_length;
void main() {
  ${CORNER}
  vec2 delta = a_segment.zw - a_segment.xy;
  float segmentLength = length(delta);
  vec2 along = segmentLength > 0.0 ? delta / segmentLength : vec2(1.0, 0.0);
  float reach = u_half_width + u_feather;
  v_local = vec2(mix(-reach, segmentLength + reach, corner.x), mix(-reach, reach, corner.y));
  v_length = segmentLength;
  vec2 position = a_segment.xy + along * v_local.x + vec2(-along.y, along.x) * v_local.y;
  ${TO_CLIP}
}`;

// The edge ramp is the one MapLibre's own line shader uses, so the stretch drawn here blends into the map's line.
// highp: the width uniforms are shared with the vertex shader and must have its precision to link.
const LINE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec4 u_color;
uniform float u_half_width;
uniform float u_feather;
in vec2 v_local;
in float v_length;
out vec4 fragColor;
void main() {
  float beyond = v_local.x - clamp(v_local.x, 0.0, v_length);
  float distanceToSegment = length(vec2(beyond, v_local.y));
  fragColor = u_color * clamp((u_half_width - distanceToSegment) / u_feather + 0.5, 0.0, 1.0);
}`;

const SEGMENT_FLOATS = 4;
const MAX_SEGMENTS = 512;
/** Vertices closer than this on screen are merged; the eye cannot tell and it bounds the work on dense routes. */
const MIN_SEGMENT_PIXELS = 0.5;

const DEGREES_TO_RADIANS = Math.PI / 180;
/** Beyond this much of the globe between the map centre and the vehicle, it is on the far side. */
const GLOBE_HORIZON_COSINE = 0.12;
const GLOBE_MAX_ZOOM = 6;

export interface LiveVehicle {
  kind: DrawableVehicle | null;
  lngLat: LngLat;
  /** Compass degrees. */
  bearing: number;
}

interface LoadedSprite {
  texture: WebGLTexture;
  halfSize: number;
  pixelRatio: number;
}

interface GraphicsState {
  gl: WebGL2RenderingContext;
  spriteProgram: WebGLProgram;
  spriteViewport: WebGLUniformLocation | null;
  spriteCenter: WebGLUniformLocation | null;
  spriteRight: WebGLUniformLocation | null;
  spriteFlip: WebGLUniformLocation | null;
  lineProgram: WebGLProgram;
  lineViewport: WebGLUniformLocation | null;
  lineColor: WebGLUniformLocation | null;
  lineHalfWidth: WebGLUniformLocation | null;
  lineFeather: WebGLUniformLocation | null;
  lineArray: WebGLVertexArrayObject;
  lineBuffer: WebGLBuffer;
  sprites: Partial<Record<DrawableVehicle, LoadedSprite>>;
}

/** One vertex array whose attributes all advance per instance, read from a single interleaved buffer. */
function instancedArray(gl: WebGL2RenderingContext, program: WebGLProgram, floatsPerInstance: number, capacity: number, attributes: readonly [name: string, size: number][]) {
  const array = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, floatsPerInstance * capacity * 4, gl.DYNAMIC_DRAW);
  let offset = 0;
  for (const [name, size] of attributes) {
    const location = gl.getAttribLocation(program, name);
    if (location >= 0) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, floatsPerInstance * 4, offset * 4);
      gl.vertexAttribDivisor(location, 1);
    }
    offset += size;
  }
  gl.bindVertexArray(null);
  return { array, buffer };
}

function uploadTexture(gl: WebGL2RenderingContext, image: ImageData): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/**
 * Draws the vehicle and the newest stretch of the route inside the map's own frame.
 *
 * Route lines go through MapLibre's worker and reach the screen a frame or more after the camera that was set in
 * the same call. Everything drawn here is projected while the map renders, so it always matches the camera of the
 * frame it appears in: the vehicle entirely, and of the line the part the worker has not delivered yet.
 */
export class LiveOverlay {
  /** Mutated in place by the scene. */
  readonly patch: TipPatch = { path: null, from: [0, 0], fromVertex: 0, toVertex: 0, to: [0, 0] };
  readonly vehicle: LiveVehicle = { kind: null, lngLat: [0, 0], bearing: 0 };
  /** Goes directly above the map's own route lines. */
  readonly tipLayer: CustomLayerInterface;
  /** Goes above the stop points and below photos and labels. */
  readonly vehicleLayer: CustomLayerInterface;

  private map: MapLibreMap | null = null;
  private graphics: GraphicsState | null = null;
  /** Set on the first exception or GL error; nothing is drawn after it and the scene takes both layers out. */
  private failed = false;
  private tipChecked = false;
  private vehicleChecked = false;
  private viewportWidth = 1;
  private viewportHeight = 1;
  private globe = false;
  private lineHalfWidth = 2;
  /** Premultiplied. */
  private readonly lineColor = new Float32Array([1, 1, 1, 1]);
  private readonly segmentData = new Float32Array(SEGMENT_FLOATS * MAX_SEGMENTS);
  private readonly probe: LngLat = [0, 0];
  private readonly iconAxis = { x: 1, y: 0 };

  /** `onFailure` is called once, with the first error either layer meets. */
  constructor(
    tipLayerId: string,
    vehicleLayerId: string,
    private readonly onFailure: (error: unknown) => void,
  ) {
    const lifecycle = {
      type: 'custom' as const,
      renderingMode: '2d' as const,
      onAdd: (map: MapLibreMap) => this.guard(() => this.attach(map)),
      onRemove: (_map: MapLibreMap, gl: WebGL2RenderingContext) => this.guard(() => this.release(gl)),
    };
    this.tipLayer = { ...lifecycle, id: tipLayerId, render: (gl) => this.guard(() => this.renderTip(gl as WebGL2RenderingContext)) };
    this.vehicleLayer = { ...lifecycle, id: vehicleLayerId, render: (gl) => this.guard(() => this.renderVehicle(gl as WebGL2RenderingContext)) };
  }

  /** Nothing thrown here may reach MapLibre's render loop, which would stop drawing the whole map. */
  private guard(run: () => void): void {
    if (this.failed) return;
    try {
      run();
    } catch (error) {
      this.failed = true;
      this.onFailure(error);
    }
  }

  /** Colour as any CSS colour string, width in CSS pixels; the same values the map's line layers use. */
  setLine(color: string, width: number): void {
    const context = createContext2D(1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    const opacity = alpha / 255;
    this.lineColor[0] = (red / 255) * opacity;
    this.lineColor[1] = (green / 255) * opacity;
    this.lineColor[2] = (blue / 255) * opacity;
    this.lineColor[3] = opacity;
    this.lineHalfWidth = width / 2;
  }

  setGlobe(globe: boolean): void {
    this.globe = globe;
  }

  private attach(map: MapLibreMap): void {
    if (this.map === map) return;
    this.map = map;
    map.on('resize', this.measure);
    this.measure();
  }

  private readonly measure = (): void => {
    const container = this.map?.getContainer();
    if (!container) return;
    this.viewportWidth = Math.max(1, container.clientWidth);
    this.viewportHeight = Math.max(1, container.clientHeight);
  };

  private release(gl: WebGL2RenderingContext): void {
    const graphics = this.graphics;
    this.graphics = null;
    if (!graphics || graphics.gl !== gl) return;
    gl.deleteProgram(graphics.spriteProgram);
    gl.deleteProgram(graphics.lineProgram);
    gl.deleteVertexArray(graphics.lineArray);
    gl.deleteBuffer(graphics.lineBuffer);
    for (const loaded of Object.values(graphics.sprites)) gl.deleteTexture(loaded.texture);
  }

  private prepare(gl: WebGL2RenderingContext): GraphicsState {
    if (this.graphics?.gl === gl) return this.graphics;
    const spriteProgram = linkProgram(gl, SPRITE_VERTEX_SHADER, SPRITE_FRAGMENT_SHADER, 'vehicle layer');
    const lineProgram = linkProgram(gl, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER, 'route tip layer');
    const segments = instancedArray(gl, lineProgram, SEGMENT_FLOATS, MAX_SEGMENTS, [['a_segment', 4]]);
    this.graphics = {
      gl,
      spriteProgram,
      spriteViewport: gl.getUniformLocation(spriteProgram, 'u_viewport'),
      spriteCenter: gl.getUniformLocation(spriteProgram, 'u_center'),
      spriteRight: gl.getUniformLocation(spriteProgram, 'u_right'),
      spriteFlip: gl.getUniformLocation(spriteProgram, 'u_flip'),
      lineProgram,
      lineViewport: gl.getUniformLocation(lineProgram, 'u_viewport'),
      lineColor: gl.getUniformLocation(lineProgram, 'u_color'),
      lineHalfWidth: gl.getUniformLocation(lineProgram, 'u_half_width'),
      lineFeather: gl.getUniformLocation(lineProgram, 'u_feather'),
      lineArray: segments.array,
      lineBuffer: segments.buffer,
      sprites: {},
    };
    return this.graphics;
  }

  private spriteFor(graphics: GraphicsState, kind: DrawableVehicle, pixelRatio: number): LoadedSprite {
    const { gl, sprites } = graphics;
    const existing = sprites[kind];
    if (existing && existing.pixelRatio === pixelRatio) return existing;
    if (existing) gl.deleteTexture(existing.texture);
    const icon = renderVehicleIcon(kind, pixelRatio);
    const loaded = { texture: uploadTexture(gl, icon.data), halfSize: icon.data.width / (2 * icon.pixelRatio), pixelRatio };
    sprites[kind] = loaded;
    return loaded;
  }

  private static blendOverMap(gl: WebGL2RenderingContext): void {
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // ---- route tip ------------------------------------------------------------------------------

  private renderTip(gl: WebGL2RenderingContext): void {
    const { patch, map } = this;
    const path = patch.path;
    if (!path || !map || this.lineHalfWidth <= 0) return;
    const checking = !this.tipChecked;
    if (checking) clearGlErrors(gl);
    const graphics = this.prepare(gl);

    const segments = this.segmentData;
    const coordinates = path.coordinates;
    const first = patch.fromVertex + 1;
    const last = Math.min(patch.toVertex, coordinates.length - 1);
    const stride = Math.max(1, Math.ceil((last - first + 1) / (MAX_SEGMENTS - 2)));
    let count = 0;
    let point = map.project(patch.from);
    let previousX = point.x;
    let previousY = point.y;
    // The passed vertices, thinned when there are very many, then the tip, which always closes the line.
    for (let index = first; ; index += stride) {
      const isTip = index > last;
      point = map.project(isTip ? patch.to : coordinates[index]);
      const deltaX = point.x - previousX;
      const deltaY = point.y - previousY;
      if (isTip || deltaX * deltaX + deltaY * deltaY >= MIN_SEGMENT_PIXELS * MIN_SEGMENT_PIXELS) {
        const offset = count * SEGMENT_FLOATS;
        segments[offset] = previousX;
        segments[offset + 1] = previousY;
        segments[offset + 2] = point.x;
        segments[offset + 3] = point.y;
        count++;
        previousX = point.x;
        previousY = point.y;
      }
      if (isTip) break;
    }

    gl.useProgram(graphics.lineProgram);
    gl.uniform2f(graphics.lineViewport, this.viewportWidth, this.viewportHeight);
    gl.uniform4fv(graphics.lineColor, this.lineColor);
    gl.uniform1f(graphics.lineHalfWidth, this.lineHalfWidth);
    gl.uniform1f(graphics.lineFeather, 1 / map.getPixelRatio());
    LiveOverlay.blendOverMap(gl);
    gl.bindVertexArray(graphics.lineArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, graphics.lineBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, segments, 0, count * SEGMENT_FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    if (checking) {
      assertGlClean(gl, 'route tip layer');
      this.tipChecked = true;
    }
  }

  // ---- vehicle --------------------------------------------------------------------------------

  projectedIconAxis(map: MapLibreMap, kind: DrawableVehicle, anchor?: { x: number; y: number }) {
    const axis = this.iconAxis;
    axis.x = 1;
    axis.y = 0;
    if (kind !== 'plane' && kind !== 'train') return axis;

    const { lngLat, bearing } = this.vehicle;
    anchor ??= map.project(lngLat);
    const heading = bearing * DEGREES_TO_RADIANS;
    const step = 360 / (512 * 2 ** map.getZoom());
    this.probe[0] = lngLat[0] + Math.sin(heading) * step;
    this.probe[1] = lngLat[1] + Math.cos(heading) * step * Math.cos(lngLat[1] * DEGREES_TO_RADIANS);
    const ahead = map.project(this.probe);
    const dx = ahead.x - anchor.x;
    const dy = ahead.y - anchor.y;
    const length = Math.hypot(dx, dy);
    if (!(length > 1e-6)) return axis;

    // The plane points up in its texture; the train points right, or left when mirrored.
    if (kind === 'train') {
      const scale = (facesLeft(kind, bearing) ? -1 : 1) / length;
      axis.x = dx * scale;
      axis.y = dy * scale;
    } else {
      axis.x = -dy / length;
      axis.y = dx / length;
    }
    return axis;
  }

  private renderVehicle(gl: WebGL2RenderingContext): void {
    const { vehicle, map } = this;
    const kind = vehicle.kind;
    if (kind === null || !map) return;
    const longitude = vehicle.lngLat[0];
    const latitude = vehicle.lngLat[1];
    if (this.globe && map.getZoom() < GLOBE_MAX_ZOOM) {
      const center = map.getCenter();
      const centerLatitude = center.lat * DEGREES_TO_RADIANS;
      const vehicleLatitude = latitude * DEGREES_TO_RADIANS;
      const facing =
        Math.sin(centerLatitude) * Math.sin(vehicleLatitude) +
        Math.cos(centerLatitude) * Math.cos(vehicleLatitude) * Math.cos((longitude - center.lng) * DEGREES_TO_RADIANS);
      if (facing < GLOBE_HORIZON_COSINE) return;
    }
    const checking = !this.vehicleChecked;
    if (checking) clearGlErrors(gl);
    const graphics = this.prepare(gl);
    gl.activeTexture(gl.TEXTURE0);
    const { texture, halfSize } = this.spriteFor(graphics, kind, map.getPixelRatio());
    const anchor = map.project(vehicle.lngLat);
    const axis = this.projectedIconAxis(map, kind, anchor);

    gl.useProgram(graphics.spriteProgram);
    gl.uniform2f(graphics.spriteViewport, this.viewportWidth, this.viewportHeight);
    gl.uniform2f(graphics.spriteCenter, anchor.x, anchor.y);
    gl.uniform2f(graphics.spriteRight, axis.x * halfSize, axis.y * halfSize);
    gl.uniform1i(graphics.spriteFlip, facesLeft(kind, vehicle.bearing) ? 1 : 0);
    LiveOverlay.blendOverMap(gl);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (checking) {
      assertGlClean(gl, 'vehicle layer');
      this.vehicleChecked = true;
    }
  }
}
