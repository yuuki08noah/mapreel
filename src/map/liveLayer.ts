import type { CustomLayerInterface, MapLibreMap } from 'maplibre-gl';
import type { LngLat } from '../core/types';
import { createContext2D } from './canvas';
import { assertGlClean, clearGlErrors, linkProgram } from './glGuard';
import type { TipPatch } from './liveTip';
import { DESIGN_SIZE, MAX_ALTITUDE_SCALE, MAX_TILT_SCALE, buildVehicleSprite, type DrawableVehicle, type VehicleSprite } from './vehicleIcons';

/** Corners of a quad from the vertex index, as a triangle strip: (0,0) (1,0) (0,1) (1,1). */
const CORNER = 'vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));';
/** Container CSS pixels to clip space. */
const TO_CLIP = 'gl_Position = vec4(position.x / u_viewport.x * 2.0 - 1.0, 1.0 - position.y / u_viewport.y * 2.0, 0.0, 1.0);';

const SPRITE_VERTEX_SHADER = `#version 300 es
uniform vec2 u_viewport;
in vec2 a_center;
in vec2 a_right;
in vec2 a_forward;
in vec4 a_uv;
in float a_opacity;
out vec2 v_uv;
out float v_opacity;
void main() {
  ${CORNER}
  vec2 position = a_center + a_right * (corner.x * 2.0 - 1.0) + a_forward * (1.0 - corner.y * 2.0);
  v_uv = mix(a_uv.xy, a_uv.zw, corner);
  v_opacity = a_opacity;
  ${TO_CLIP}
}`;

const SPRITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
in vec2 v_uv;
in float v_opacity;
out vec4 fragColor;
void main() {
  fragColor = texture(u_texture, v_uv) * v_opacity;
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

const SPRITE_FLOATS = 11;
const MAX_SPRITES = 384;
const SEGMENT_FLOATS = 4;
const MAX_SEGMENTS = 512;
/** Vertices closer than this on screen are merged; the eye cannot tell and it bounds the work on dense routes. */
const MIN_SEGMENT_PIXELS = 0.5;

const EARTH_CIRCUMFERENCE_METERS = 40075016.686;
const METERS_PER_DEGREE = EARTH_CIRCUMFERENCE_METERS / 360;
const TILE_SIZE = 512;
const DEGREES_TO_RADIANS = Math.PI / 180;
/** Ground distance, in screen pixels at the vehicle, between the points projected to find how the ground lies on screen. */
const PROBE_PIXELS = 24;
/** Device pixels between two copies of a slice; small enough for the sides to read as solid. */
const SLICE_SPACING = 1.25;
const MAX_SLICE_STEPS = 48;
/** A tapering solid needs its widest slice even when its sides have no height on screen. */
const MIN_TAPER_STEPS = 24;
/** Sides thinner than this many device pixels are left out, so a camera looking straight down draws the top faces alone. */
const MIN_SIDE_PIXELS = 0.4;
/** Screen pixels a vehicle at full altitude rises above its ground position when seen from the side. */
const ALTITUDE_LIFT = 44;
/** Screen pixels the shadow slides away at full altitude when seen from above. */
const SHADOW_DRIFT = 16;
/** Beyond this much of the globe between the map centre and the vehicle, it is on the far side. */
const GLOBE_HORIZON_COSINE = 0.12;
const GLOBE_MAX_ZOOM = 6;
/** `TEXTURE_MAX_ANISOTROPY_EXT`; the same number in every implementation of EXT_texture_filter_anisotropic. */
const TEXTURE_MAX_ANISOTROPY = 0x84fe;

export interface LiveVehicle {
  kind: DrawableVehicle | null;
  lngLat: LngLat;
  /** Compass degrees. */
  bearing: number;
  /** 0..1 */
  altitude: number;
}

interface LoadedSprite {
  sprite: VehicleSprite;
  atlas: WebGLTexture;
  shadow: WebGLTexture;
}

interface GraphicsState {
  gl: WebGL2RenderingContext;
  spriteProgram: WebGLProgram;
  spriteViewport: WebGLUniformLocation | null;
  spriteArray: WebGLVertexArrayObject;
  spriteBuffer: WebGLBuffer;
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

function uploadTexture(gl: WebGL2RenderingContext, image: TexImageSource, anisotropy: number): WebGLTexture {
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
  // A tilted vehicle is squeezed in one direction only; without this the mipmaps would blur it in both.
  if (anisotropy > 1) gl.texParameterf(gl.TEXTURE_2D, TEXTURE_MAX_ANISOTROPY, anisotropy);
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
  readonly vehicle: LiveVehicle = { kind: null, lngLat: [0, 0], bearing: 0, altitude: 0 };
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
  private anisotropy = 1;
  private viewportWidth = 1;
  private viewportHeight = 1;
  private globe = false;
  private lineHalfWidth = 2;
  /** Premultiplied. */
  private readonly lineColor = new Float32Array([1, 1, 1, 1]);
  private readonly spriteData = new Float32Array(SPRITE_FLOATS * MAX_SPRITES);
  private readonly segmentData = new Float32Array(SEGMENT_FLOATS * MAX_SEGMENTS);
  private readonly probe: LngLat = [0, 0];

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
    gl.deleteVertexArray(graphics.spriteArray);
    gl.deleteVertexArray(graphics.lineArray);
    gl.deleteBuffer(graphics.spriteBuffer);
    gl.deleteBuffer(graphics.lineBuffer);
    for (const loaded of Object.values(graphics.sprites)) {
      gl.deleteTexture(loaded.atlas);
      gl.deleteTexture(loaded.shadow);
    }
  }

  private prepare(gl: WebGL2RenderingContext): GraphicsState {
    if (this.graphics?.gl === gl) return this.graphics;
    const spriteProgram = linkProgram(gl, SPRITE_VERTEX_SHADER, SPRITE_FRAGMENT_SHADER, 'vehicle layer');
    const lineProgram = linkProgram(gl, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER, 'route tip layer');
    const sprites = instancedArray(gl, spriteProgram, SPRITE_FLOATS, MAX_SPRITES, [
      ['a_center', 2],
      ['a_right', 2],
      ['a_forward', 2],
      ['a_uv', 4],
      ['a_opacity', 1],
    ]);
    const segments = instancedArray(gl, lineProgram, SEGMENT_FLOATS, MAX_SEGMENTS, [['a_segment', 4]]);
    const anisotropic = gl.getExtension('EXT_texture_filter_anisotropic');
    this.anisotropy = anisotropic ? Math.min(4, gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) : 1;
    this.graphics = {
      gl,
      spriteProgram,
      spriteViewport: gl.getUniformLocation(spriteProgram, 'u_viewport'),
      spriteArray: sprites.array,
      spriteBuffer: sprites.buffer,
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
    if (existing && existing.sprite.pixelRatio === pixelRatio) return existing;
    if (existing) {
      gl.deleteTexture(existing.atlas);
      gl.deleteTexture(existing.shadow);
    }
    const sprite = buildVehicleSprite(kind, pixelRatio);
    const loaded = { sprite, atlas: uploadTexture(gl, sprite.atlas, this.anisotropy), shadow: uploadTexture(gl, sprite.shadow, 1) };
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

  private renderVehicle(gl: WebGL2RenderingContext): void {
    const { vehicle, map } = this;
    const kind = vehicle.kind;
    if (kind === null || !map) return;
    const longitude = vehicle.lngLat[0];
    const latitude = vehicle.lngLat[1];
    const zoom = map.getZoom();
    if (this.globe && zoom < GLOBE_MAX_ZOOM) {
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
    const pixelRatio = map.getPixelRatio();
    const { sprite, atlas, shadow } = this.spriteFor(graphics, kind, pixelRatio);

    // How the ground around the vehicle lies on screen: one step ahead and one to the right, both projected.
    const cosLatitude = Math.max(0.01, Math.cos(latitude * DEGREES_TO_RADIANS));
    const probeDegrees = (PROBE_PIXELS * EARTH_CIRCUMFERENCE_METERS * cosLatitude) / (TILE_SIZE * 2 ** zoom) / METERS_PER_DEGREE;
    const heading = vehicle.bearing * DEGREES_TO_RADIANS;
    const sinHeading = Math.sin(heading);
    const cosHeading = Math.cos(heading);
    const probe = this.probe;
    const anchor = map.project(vehicle.lngLat);
    const anchorX = anchor.x;
    const anchorY = anchor.y;
    probe[0] = longitude + (sinHeading * probeDegrees) / cosLatitude;
    probe[1] = latitude + cosHeading * probeDegrees;
    const ahead = map.project(probe);
    probe[0] = longitude + (cosHeading * probeDegrees) / cosLatitude;
    probe[1] = latitude - sinHeading * probeDegrees;
    const aside = map.project(probe);
    let forwardX = ahead.x - anchorX;
    let forwardY = ahead.y - anchorY;
    let rightX = aside.x - anchorX;
    let rightY = aside.y - anchorY;
    // The vehicle keeps its size wherever it is on screen: the ground's widest direction is drawn at full size and
    // only the squeeze from tilt (or the globe curving away) remains.
    const squaredSum = forwardX * forwardX + forwardY * forwardY + rightX * rightX + rightY * rightY;
    const area = forwardX * rightY - forwardY * rightX;
    const widest = Math.sqrt((squaredSum + Math.sqrt(Math.max(0, squaredSum * squaredSum - 4 * area * area))) / 2);
    if (!(widest > 1e-6)) return;
    forwardX /= widest;
    forwardY /= widest;
    rightX /= widest;
    rightY /= widest;

    // Screen direction of "up": where the ground runs away from the camera, as far as the tilt shows it.
    const pitch = map.getPitch() * DEGREES_TO_RADIANS;
    const sinPitch = Math.sin(pitch);
    const away = map.getBearing() * DEGREES_TO_RADIANS - heading;
    let upX = forwardX * Math.cos(away) + rightX * Math.sin(away);
    let upY = forwardY * Math.cos(away) + rightY * Math.sin(away);
    const upLength = Math.hypot(upX, upY);
    if (upLength > 1e-6) {
      upX = (upX / upLength) * sinPitch;
      upY = (upY / upLength) * sinPitch;
    } else {
      upX = 0;
      upY = -sinPitch;
    }

    const altitude = Math.min(Math.max(vehicle.altitude, 0), 1);
    const size = (1 + (MAX_ALTITUDE_SCALE - 1) * altitude) * (1 + (MAX_TILT_SCALE - 1) * sinPitch * sinPitch);
    const data = this.spriteData;

    gl.useProgram(graphics.spriteProgram);
    gl.uniform2f(graphics.spriteViewport, this.viewportWidth, this.viewportHeight);
    LiveOverlay.blendOverMap(gl);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(graphics.spriteArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, graphics.spriteBuffer);

    // Shadow: on the ground, sliding away from under the vehicle as it climbs. Seen from the side the climb itself
    // shows, so the slide fades out.
    const drift = altitude * SHADOW_DRIFT * Math.cos(pitch);
    const shadowHalf = (sprite.shadowCssSize / 2) * (1 + 0.2 * altitude);
    data[0] = anchorX + drift * 0.6;
    data[1] = anchorY + drift;
    data[2] = rightX * shadowHalf;
    data[3] = rightY * shadowHalf;
    data[4] = forwardX * shadowHalf;
    data[5] = forwardY * shadowHalf;
    data[6] = 0;
    data[7] = 0;
    data[8] = 1;
    data[9] = 1;
    data[10] = 0.55 - 0.25 * altitude;
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, SPRITE_FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);

    const unit = (sprite.cssSize * size) / DESIGN_SIZE;
    const half = (sprite.cssSize * size) / 2;
    const baseX = anchorX + upX * altitude * ALTITUDE_LIFT;
    const baseY = anchorY + upY * altitude * ALTITUDE_LIFT;
    const { columns, rows, gutter, taper } = sprite;
    let count = 0;
    for (const slice of sprite.slices) {
      const span = slice.to - slice.from;
      let steps = 0;
      if (span > 0) {
        const sidePixels = span * unit * sinPitch * pixelRatio;
        if (!taper && sidePixels < MIN_SIDE_PIXELS) continue;
        steps = Math.min(MAX_SLICE_STEPS, Math.max(taper ? MIN_TAPER_STEPS : 1, Math.ceil(sidePixels / SLICE_SPACING)));
      }
      const column = slice.cell % columns;
      const row = (slice.cell - column) / columns;
      for (let step = 0; step <= steps && count < MAX_SPRITES; step++) {
        const height = steps > 0 ? slice.from + (span * step) / steps : slice.to;
        const extent = taper ? half * taper(height) : half;
        const offset = count * SPRITE_FLOATS;
        data[offset] = baseX + upX * height * unit;
        data[offset + 1] = baseY + upY * height * unit;
        data[offset + 2] = rightX * extent;
        data[offset + 3] = rightY * extent;
        data[offset + 4] = forwardX * extent;
        data[offset + 5] = forwardY * extent;
        data[offset + 6] = (column + gutter) / columns;
        data[offset + 7] = (row + gutter) / rows;
        data[offset + 8] = (column + 1 - gutter) / columns;
        data[offset + 9] = (row + 1 - gutter) / rows;
        data[offset + 10] = 1;
        count++;
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * SPRITE_FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
    if (checking) {
      assertGlClean(gl, 'vehicle layer');
      this.vehicleChecked = true;
    }
  }
}
