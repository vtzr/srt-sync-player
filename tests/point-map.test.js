const test = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('./load-scripts');

const { buildPointMap, toVideoTime, toFileTime } = loadScripts(
  ['point-map.js'],
  ['buildPointMap', 'toVideoTime', 'toFileTime'],
);

const MINUTE = 60000;
const cues = Array.from({ length: 1200 }, (_, i) => ({ start: i * 5000, end: i * 5000 + 2000 }));
const mark = (transform, minutes) =>
  minutes.map((minute) => ({ fileMs: minute * MINUTE, videoMs: transform(minute * MINUTE) }));

test('applies the global offset when there are no points', () => {
  const map = buildPointMap([], cues, 750);
  assert.equal(toVideoTime(map.segments, 1000), 1750);
});

test('shifts everything from a single point', () => {
  const map = buildPointMap(
    mark((time) => time + 3000, [2]),
    cues,
    0,
  );
  assert.equal(toVideoTime(map.segments, 0), 3000);
  assert.equal(toVideoTime(map.segments, 90 * MINUTE), 90 * MINUTE + 3000);
});

test('recognizes a frame rate mismatch', () => {
  const map = buildPointMap(
    mark((time) => (time * 25) / 23.976 + 500, [1, 20, 60]),
    cues,
    0,
  );
  assert.ok(Math.abs(map.rate - 25 / 23.976) < 1e-9);
  assert.equal(map.jumps, 0);
});

test('keeps earlier lines untouched after a cut', () => {
  const cut = (time) => time + (time >= 30 * MINUTE ? 20000 : 0);
  const map = buildPointMap(mark(cut, [1, 10, 30, 50]), cues, 0);
  assert.equal(map.jumps, 1);
  assert.equal(toVideoTime(map.segments, 29 * MINUTE), 29 * MINUTE);
  assert.equal(toVideoTime(map.segments, 40 * MINUTE), 40 * MINUTE + 20000);
});

test('interpolates between points when timing drifts', () => {
  const drift = (time) => time + 15000 * Math.sin(time / (15 * MINUTE));
  const points = mark(drift, [1, 8, 15, 22, 29, 36, 43, 50, 57, 64]);
  const map = buildPointMap(points, cues, 0);
  assert.equal(map.isDrifting, true);
  assert.equal(map.jumps, 0);
  for (const point of points) {
    assert.ok(Math.abs(toVideoTime(map.segments, point.fileMs) - point.videoMs) < 0.01);
  }
  const middle = 25.5 * MINUTE;
  assert.ok(Math.abs(toVideoTime(map.segments, middle) - drift(middle)) < 1000);
});

test('converts back to file time', () => {
  const map = buildPointMap(
    mark((time) => time * 1.04, [1, 30, 60]),
    cues,
    0,
  );
  const videoMs = toVideoTime(map.segments, 45 * MINUTE);
  assert.ok(Math.abs(toFileTime(map.segments, videoMs) - 45 * MINUTE) < 0.01);
});
