import type { CustomLayerInterface, CustomRenderMethodInput, MapLibreMap } from 'maplibre-gl';
import { assertGlClean, clearGlErrors, linkProgram } from './glGuard';

const VERTEX_SHADER = `#version 300 es
out vec2 v_ndc;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_ndc = corner * 2.0 - 1.0;
  gl_Position = vec4(v_ndc, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec3 u_space;
uniform vec3 u_glow_color;
uniform float u_glow;
uniform vec3 u_globe_center;
uniform float u_globe_radius;
uniform vec4 u_ray;
in vec2 v_ndc;
out vec4 fragColor;
void main() {
  vec3 color = u_space;
  if (u_glow > 0.0) {
    vec3 ray = normalize(vec3(v_ndc * u_ray.xy + u_ray.zw, -1.0));
    float miss = length(u_globe_center - dot(u_globe_center, ray) * ray);
    float height = max(miss / u_globe_radius - 1.0, 0.0);
    float glow = u_glow * (0.6 * exp(-height * 18.0) + 0.22 * exp(-height * 4.5));
    color = mix(u_space, u_glow_color, min(glow, 1.0));
  }
  // A dark gradient this smooth bands in 8 bits (and worse after video encoding); a pixel of noise hides the steps.
  float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  fragColor = vec4(color + (noise - 0.5) / 255.0, 1.0);
}`;

const TILE_SIZE = 512;
const MAX_GLOBE_LATITUDE = 85.051129;
/** The globe's edge is far off screen above this zoom; the halo fades out before then. */
const GLOW_FADE_START_ZOOM = 5;
const GLOW_FADE_END_ZOOM = 6.5;

export interface BackdropColors {
  /** Colour of empty space, 0..1 sRGB. */
  space: readonly [number, number, number];
  /** Colour of the halo hugging the globe. */
  glow: readonly [number, number, number];
}

/**
 * Fills whatever the map left transparent (space around the globe, gaps beyond the world edge) and draws a soft
 * halo around the globe, so the canvas is always opaque and preview and export show the same backdrop.
 * Must be the top layer: it blends destination-over, painting only where nothing opaque was drawn.
 */
export class SpaceBackdrop implements CustomLayerInterface {
  readonly id = 'space-backdrop';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;
  private colors: BackdropColors = { space: [0, 0, 0], glow: [0, 0, 0] };
  private map: MapLibreMap | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: Record<'space' | 'glowColor' | 'glow' | 'center' | 'radius' | 'ray', WebGLUniformLocation | null> | null = null;
  /** Set on the first exception or GL error; nothing is drawn after it and the scene takes the layer out. */
  private failed = false;
  private checked = false;

  /** `onFailure` is called once, with the first error the layer meets. */
  constructor(private readonly onFailure: (error: unknown) => void) {}

  setColors(colors: BackdropColors): void {
    this.colors = colors;
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    this.guard(() => {
      this.map = map;
      const program = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER, 'space backdrop');
      this.program = program;
      this.uniforms = {
        space: gl.getUniformLocation(program, 'u_space'),
        glowColor: gl.getUniformLocation(program, 'u_glow_color'),
        glow: gl.getUniformLocation(program, 'u_glow'),
        center: gl.getUniformLocation(program, 'u_globe_center'),
        radius: gl.getUniformLocation(program, 'u_globe_radius'),
        ray: gl.getUniformLocation(program, 'u_ray'),
      };
    });
  }

  onRemove(_map: MapLibreMap, gl: WebGL2RenderingContext): void {
    const program = this.program;
    this.program = null;
    this.uniforms = null;
    this.map = null;
    if (program) this.guard(() => gl.deleteProgram(program));
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    this.guard(() => this.draw(gl, input));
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

  private draw(gl: WebGLRenderingContext | WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const { program, uniforms, map } = this;
    if (!program || !uniforms || !map) return;
    const checking = !this.checked;
    if (checking) clearGlErrors(gl);
    gl.useProgram(program);
    gl.uniform3fv(uniforms.space, this.colors.space);

    const projection = input.projectionMatrix;
    const globe = input.modelViewProjectionMatrix;
    const zoom = map.getZoom();
    const fade = Math.min(Math.max((GLOW_FADE_END_ZOOM - zoom) / (GLOW_FADE_END_ZOOM - GLOW_FADE_START_ZOOM), 0), 1);
    // The halo is placed by undoing a plain perspective projection; anything else gets a flat backdrop.
    const isPerspective = projection[11] === -1 && projection[15] === 0 && projection[0] !== 0 && projection[5] !== 0;
    const glow = isPerspective ? fade * input.defaultProjectionData.projectionTransition : 0;
    gl.uniform1f(uniforms.glow, glow);
    if (glow > 0) {
      // The globe is a unit sphere at the model origin, so the matrix's last column is its centre in clip space.
      const viewZ = -globe[15];
      const latitude = Math.min(Math.abs(map.getCenter().lat), MAX_GLOBE_LATITUDE);
      gl.uniform3f(uniforms.center, (globe[12] - projection[8] * viewZ) / projection[0], (globe[13] - projection[9] * viewZ) / projection[5], viewZ);
      gl.uniform1f(uniforms.radius, (TILE_SIZE * 2 ** zoom) / (2 * Math.PI) / Math.cos((latitude * Math.PI) / 180));
      gl.uniform4f(uniforms.ray, 1 / projection[0], 1 / projection[5], projection[8] / projection[0], projection[9] / projection[5]);
      gl.uniform3fv(uniforms.glowColor, this.colors.glow);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (checking) {
      assertGlClean(gl, 'space backdrop');
      this.checked = true;
    }
  }
}
