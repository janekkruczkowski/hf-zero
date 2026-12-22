import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import assert from 'node:assert/strict'
import {
  Sequence,
  TransitionSeries,
  transitionSeriesDuration,
  transitionSeriesStartOffsets,
  withFrameContext,
  getFrameContext,
  Still
} from '../sdk/player/react.mjs'
import { presentationStyle } from '../sdk/player/series.mjs'
const h = React.createElement
assert.equal(transitionSeriesDuration([10, 12, 10], [3, 2]), 27)
assert.deepEqual(transitionSeriesStartOffsets([10, 12, 10], [3, 2]), [0, 7, 17])
assert.throws(() => transitionSeriesDuration([10, 3, 8], [2, 2]), /exceeds/)
const Card = ({ name }) => {
  const { frame, config } = getFrameContext()
  return h('p', null, name + '@' + frame + '/' + config.durationInFrames)
}
for (const effect of ['none', 'fade', 'slide', 'wipe', 'clockWipe', 'iris', 'flip', 'cube']) {
  assert.equal(typeof presentationStyle(effect, 0.25, true), 'object')
  const picture = (frame) =>
    renderToStaticMarkup(
      withFrameContext(
        frame,
        { fps: 24, durationInFrames: 17 },
        h(
          TransitionSeries,
          null,
          h(Sequence, { durationInFrames: 10 }, h(Card, { name: 'A' })),
          h(TransitionSeries.Transition, { presentation: effect, durationInFrames: 3 }),
          h(TransitionSeries.Sequence, { durationInFrames: 10 }, h(Card, { name: 'B' }))
        )
      )
    )
  assert.match(picture(7), /B@0\/10/)
  assert.match(picture(7), /A@7\/10/)
  assert.doesNotMatch(picture(10), /A@/)
  assert.match(picture(10), /B@3\/10/)
  assert.equal(picture(17), '')
}
assert.ok(Still)
console.log(
  'OK React transition series, eight presentation styles, clip overlaps and local frame contexts'
)
