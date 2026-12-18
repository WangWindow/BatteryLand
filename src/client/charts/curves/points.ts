import type { ECharts } from "echarts/core"
import type { Line } from "./LinePlot"

// ECharts owns the axes, zoom, tooltip and hit testing. Only the measured
// capacity markers use this optional layer. Coordinates are uploaded once.
const vertex = `#version 300 es
layout(location=0) in vec2 point;
uniform vec4 bounds;
uniform vec2 visible;
uniform float diameter;
void main(){
  vec2 p=mix(bounds.xy,bounds.zw,point);
  gl_Position=vec4(p,0.,1.);
  if(point.x<visible.x || point.x>visible.y) gl_Position.x=2.;
  gl_PointSize=diameter;
}`
const fragment = `#version 300 es
precision mediump float;
uniform vec4 color;
out vec4 pixel;
void main(){
  vec2 offset=gl_PointCoord-vec2(.5);
  if(dot(offset,offset)>.25) discard;
  pixel=color;
}`

export function pointLayer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false })
  if (!gl) throw new Error("WebGL2 unavailable")
  const program = gl.createProgram()
  const buffer = gl.createBuffer()
  if (!program || !buffer) throw new Error("No graphics memory")
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind)
    if (!shader) throw new Error("Missing shader")
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Point shader unavailable")
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL method that selects the linked shaders.
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.enable(gl.BLEND)
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const bounds = uniform("bounds"),
    visible = uniform("visible")
  const color = uniform("color"),
    diameter = uniform("diameter")
  let lower = [0, 0],
    upper = [1, 1]
  const groups: { offset: number; length: number; rgba: number[] }[] = []
  return {
    set(lines: Line[], min: number, max: number) {
      const sources = lines.filter((l) => l.scatter)
      const points = new Float32Array(sources.reduce((n, line) => n + 2 * line.points.length, 0))
      let bottom = Infinity,
        top = -Infinity,
        n = 0
      for (const source of sources)
        for (const [, v] of source.points)
          if (v !== null) {
            bottom = Math.min(bottom, v)
            top = Math.max(top, v)
          }
      lower = [min, bottom]
      upper = [max, top]
      groups.length = 0
      for (const source of sources) {
        const offset = n
        for (const [x, y] of source.points) {
          if (y === null) continue
          points[n++] = (x - min) / (max - min || 1)
          points[n++] = (y - bottom) / (top - bottom || 1)
        }
        const rgb = Number.parseInt(source.color.slice(1), 16)
        groups.push({
          offset: offset / 2,
          length: (n - offset) / 2,
          rgba: [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, source.faint ? 0.35 : 0.78],
        })
      }
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW)
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Point buffer unavailable")
    },
    draw(chart: ECharts, range: { start: number; end: number }) {
      const width = chart.getWidth(),
        height = chart.getHeight()
      if (!width || !height || gl.isContextLost()) return
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.round(width * ratio),
        h = Math.round(height * ratio)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }
      // Use the public axis transforms, including fractional zoom limits.
      const [x0, y0] = chart.convertToPixel({ seriesIndex: 0 }, lower)
      const [x1, y1] = chart.convertToPixel({ seriesIndex: 0 }, upper)
      if (x0 === undefined || x1 === undefined || y0 === undefined || y1 === undefined) return
      gl.uniform4f(bounds, (2 * x0) / width - 1, 1 - (2 * y0) / height, (2 * x1) / width - 1, 1 - (2 * y1) / height)
      gl.uniform2f(visible, range.start / 100, range.end / 100)
      gl.uniform1f(diameter, 3 * ratio)
      gl.clear(gl.COLOR_BUFFER_BIT)
      for (const group of groups) {
        gl.uniform4fv(color, group.rgba)
        gl.drawArrays(gl.POINTS, group.offset, group.length)
      }
    },
    dispose() {
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    },
  }
}
