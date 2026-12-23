import { test } from 'node:test';
import assert from 'node:assert/strict';
import { END_MS, FADE_START_MS, FRAME_TICK_MS, headerFrameElapsed, starAt, starBrightness } from '../../public/starfield.mjs';

test('Astra reference coordinates preserve the selected cells, offsets and phases through u64 wrapping', () => {
  assert.deepEqual(starAt(0, 0), { offsetX: -2, offsetY: -2.1, period: 4, phaseOffset: 0 });
  assert.equal(starAt(8, 1), null);
  assert.deepEqual(starAt(8, 2), { offsetX: 2, offsetY: -.7, period: 6.4, phaseOffset: 137 / 997 });
  assert.deepEqual(starAt(65535, 65535), { offsetX: -2, offsetY: -.7, period: 6.7, phaseOffset: 540 / 997 });

  const field = Array.from({ length: 100 }, (_, column) =>
    Array.from({ length: 10 }, (_, row) => starAt(column, row))).flat().filter(Boolean);
  assert.equal(new Set(field.map(star => `${star.offsetX},${star.offsetY}`)).size, 8);
  assert.ok(field.every(star => star.period >= 4 && star.period <= 7));
});

test('Astra pulses at the reference cadence then freezes its phase for the last second', () => {
  assert.deepEqual([FRAME_TICK_MS, FADE_START_MS, END_MS], [150, 14_000, 15_000]);
  const star = starAt(0, 0);
  const near = (time, expected) => assert.ok(Math.abs(starBrightness(star, time) - expected) < 1e-6);
  near(0, 0);
  near(1500, .21268986);
  near(2000, .55);
  near(2300, .39295322);
  near(6000, .55);
  near(14000, .55);
  near(14500, .275);
  near(14950, 0);
  near(15000, 0);
  near(20000, 0);
});

test('the header repeats the same field after a clear seam at every 15-second boundary', () => {
  const star = starAt(0, 0);
  for (const start of [0, END_MS, 2 * END_MS]) {
    assert.equal(headerFrameElapsed(start + FADE_START_MS), FADE_START_MS);
    assert.equal(starBrightness(star, headerFrameElapsed(start + 14_500)), .275);
    assert.equal(starBrightness(star, headerFrameElapsed(start + 2000)), .55);
  }
  for (const boundary of [END_MS, 2 * END_MS]) {
    assert.equal(starBrightness(star, headerFrameElapsed(boundary)), 0);
    assert.equal(headerFrameElapsed(boundary + FRAME_TICK_MS), FRAME_TICK_MS);
  }
});
