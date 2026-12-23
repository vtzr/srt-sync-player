const test = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('./load-scripts');

const { alignCues, alignToAudio, estimateDoubt, FRAME_SECONDS, BAND_COUNT } = loadScripts(
  ['audio-features.js', 'aligner.js'],
  ['alignCues', 'alignToAudio', 'estimateDoubt', 'FRAME_SECONDS', 'BAND_COUNT'],
);

function createRandom(seed) {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function createSpeech(minutes) {
  const random = createRandom(11);
  const spans = [];
  let time = 5;
  while (time < minutes * 60 - 10) {
    const duration = 0.8 + random() * 2.5;
    spans.push([time, time + duration]);
    time += duration + 0.3 + random() * (random() < 0.1 ? 12 : 3);
  }
  return spans;
}

function createCurve(spans, minutes) {
  const curve = new Float32Array(Math.ceil((minutes * 60) / FRAME_SECONDS)).fill(-0.6);
  for (const [start, end] of spans) curve.fill(1, start / FRAME_SECONDS, end / FRAME_SECONDS);
  return curve;
}

const driftAt = (time) => 6 * Math.sin(time / 200);
const speech = createSpeech(20);
const subtitles = speech.map(([start, end]) => [start - driftAt(start), end - driftAt(start)]);
const medianError = (offsets) => {
  const errors = speech.map(([start], i) => Math.abs(subtitles[i][0] + offsets[i] - start)).sort((a, b) => a - b);
  return errors[errors.length >> 1];
};

test('follows a continuously drifting offset', () => {
  const { offsets } = alignCues(createCurve(speech, 20), subtitles);
  assert.ok(medianError(offsets) < 0.15);
});

test('honors lines pinned by the user', () => {
  const pins = new Map([[40, 9]]);
  const { offsets } = alignCues(createCurve(speech, 20), subtitles, { pins });
  assert.ok(Math.abs(offsets[40] - 9) < 0.05);
});

test('learns the speech profile from band energy', async () => {
  const random = createRandom(23);
  const curve = createCurve(speech, 20);
  const bandEnergy = new Float32Array(curve.length * BAND_COUNT);
  for (let i = 0; i < curve.length; i++) {
    for (let band = 0; band < BAND_COUNT; band++) {
      const speechLevel = band >= 2 && band <= 5 && curve[i] > 0 ? 12 : 0;
      bandEnergy[i * BAND_COUNT + band] = -60 + speechLevel + random() * 10;
    }
  }
  const result = await alignToAudio(bandEnergy, subtitles, new Map());
  assert.equal(result.rate, 1);
  assert.ok(medianError(result.offsets) < 0.2);
});

test('doubts lines where the speech is unclear', () => {
  const [mutedStart, mutedEnd] = [500, 620];
  const curve = createCurve(speech, 20);
  curve.fill(0, mutedStart / FRAME_SECONDS, mutedEnd / FRAME_SECONDS);
  const doubt = estimateDoubt(curve, subtitles, alignCues(curve, subtitles), new Map());
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const isMuted = ([start]) => start > mutedStart + 20 && start < mutedEnd - 20;
  const muted = average([...doubt].filter((_, i) => isMuted(speech[i])));
  const clear = average([...doubt].filter((_, i) => speech[i][0] < mutedStart - 60));
  assert.ok(muted > clear * 2);
});
