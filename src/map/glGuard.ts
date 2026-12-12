type GL = WebGLRenderingContext | WebGL2RenderingContext;

/** Most errors that a driver flags on a draw call do not throw; they are only seen by reading the error flags. */
const MAX_FLAGS = 8;

/** Clears error flags left by earlier work, so the next check only sees what follows. */
export function clearGlErrors(gl: GL): void {
  for (let index = 0; index < MAX_FLAGS; index++) {
    if (gl.getError() === gl.NO_ERROR) return;
  }
}

/** Throws when the context is lost or any call since the last clear left an error flag. Stalls the GPU: check once, not per frame. */
export function assertGlClean(gl: GL, what: string): void {
  if (gl.isContextLost()) throw new Error(`${what}: the WebGL context was lost`);
  const error = gl.getError();
  if (error !== gl.NO_ERROR) throw new Error(`${what}: WebGL error 0x${error.toString(16)}`);
}

export function linkProgram(gl: GL, vertexSource: string, fragmentSource: string, what: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error(`${what}: no shader could be created`);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  const log = gl.getProgramInfoLog(program);
  gl.deleteProgram(program);
  throw new Error(`${what}: shaders did not link${log ? `: ${log}` : ''}`);
}
