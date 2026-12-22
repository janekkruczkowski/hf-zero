import assert from 'node:assert/strict'
import { Easing, interpolate, measureSpring, spring, random } from '../src/tween.mjs'
import * as paths from '../src/paths.mjs'
import * as shapes from '../src/shapes.mjs'
import * as noise from '../src/noise.mjs'
import { interpolateColors } from '../src/color.mjs'
const near = (x, y, eps = 0.0001) => assert.ok(Math.abs(x - y) < eps, x + ' vs ' + y)
for (const damping of [4, 20, 100]) {
  const opts = { fps: 60, config: { damping } }
  const end = measureSpring(opts)
  assert.ok(end > 1 && end < 600)
  near(spring({ ...opts, frame: 0 }), 0)
  near(spring({ ...opts, frame: end }), 1, 0.005)
  near(spring({ ...opts, frame: 24, durationInFrames: 24 }), 1)
  near(spring({ ...opts, frame: 24, durationInFrames: 24, reverse: true }), 0)
  near(spring({ ...opts, frame: 0, durationInFrames: 24, reverse: true }), 1)
}
assert.ok(spring({ frame: 9, fps: 30, config: { damping: 4 } }) > 1)
assert.equal(spring({ frame: 9, fps: 30, config: { damping: 4, overshootClamping: true } }), 1)
assert.equal(measureSpring({ fps: 24, config: { damping: 0 } }), Infinity)
assert.throws(() => spring({ frame: 0, fps: 0 }))
near(interpolate(1.5, [0, 1, 2], [0, 10, 50], { easing: Easing.quad }), 20)
near(interpolate(-1, [0, 4], [0, 8], { extrapolateLeft: 'wrap' }), 6)
near(interpolate(10, [1, 5], [0, 8], { extrapolateRight: 'clamp' }), 8)
near(Easing.inOut(Easing.cubic)(0.75), 0.9375)
near(Easing.bezier(0.45, 0, 0.55, 1)(0.5), 0.5)
near(Easing.out(Easing.quad)(0.25), 0.4375)
assert.equal(interpolateColors(0.5, [0, 1], ['red', 'blue']), 'rgb(128, 0, 128)')
assert.equal(random(360), random(360))
assert.notEqual(random(360), random(361))
for (const field of Object.values(noise)) {
  const sample = (seed) => field(seed, 0.31, 0.42, 0.67, 0.8)
  near(sample('x'), sample('x'))
  assert.ok(Math.abs(sample('x')) <= 1 && sample('x') !== sample('y'))
}
console.log('OK analytic under-, critically and overdamped springs, easing, seeded 2D–4D fields')
const curve = 'M0 0 C10 0 10 10 20 10 L20 20 Z'
const d = 'M 1 1 L4 5'
near(paths.getLength(d), 5)
near(paths.getTangentAtLength(d, 0).x, 0.6)
near(paths.getPointAtLength(d, 2.5).y, 3)
const dashed = paths.evolvePath(0.4, d)
near(dashed.strokeDashoffset, 3)
for (const source of [curve, d, 'M0 10l20 10 a30 40 30 1 1 30 20z']) {
  near(paths.getLength(paths.serializeInstructions(paths.parsePath(source))), paths.getLength(source))
  near(paths.getLength(paths.reversePath(source)), paths.getLength(source), 0.8)
}
near(paths.getLength(paths.cutPath(curve, 11)), 11)
near(paths.getLength(paths.warpPath(d, ({ x, y }) => ({ x: x * 2, y: y * 2 }))), 10)
near(paths.getLength(paths.interpolatePaths(0.5, [0, 1], ['M0 0 L0 12', 'M0 0 L0 4'])), 8)
near(paths.getBoundingBox(paths.centerPath(d)).x1, -1.5)
assert.equal(paths.getSubpaths(d + ' M 1 2 L4 10').length, 2)
const fixtures = {
  Arrow: {},
  Circle: { radius: 12 },
  Callout: {},
  Ellipse: { rx: 12, ry: 7 },
  Heart: { height: 35 },
  Pie: { radius: 75, progress: 0.45 },
  Polygon: { points: 6, radius: 20 },
  Rect: { width: 80, height: 56, cornerRadius: 5 },
  Spark: { width: 32, height: 18 },
  Star: { points: 5, innerRadius: 8, outerRadius: 25 },
  Triangle: { length: 30, direction: 'up' }
}
for (const [type, options] of Object.entries(fixtures)) {
  const s = shapes['make' + type](options)
  assert.ok(s.width > 0 && s.height > 0 && paths.getLength(s.path) > 0)
  assert.equal(shapes[type](options).type, 'svg')
}
near(paths.getLength(shapes.makeCircle({ radius: 12 }).path), 24 * Math.PI)
console.log('OK SVG lengths, tangent, partial cubic, morphs, warp and 11 shape generators')
