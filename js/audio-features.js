const FRAME_SECONDS = 0.032;
const BAND_COUNT = 8;
const BAND_EDGES = [1, 3, 6, 11, 16, 24, 37, 64, 120];
const FIRST_SPEECH_BAND = 2;
const LAST_SPEECH_BAND = 5;

const toFrames = (seconds) => Math.round(seconds / FRAME_SECONDS);

function writeBandEnergy(spectrum, output) {
  for (let band = 0; band < BAND_COUNT; band++) {
    let energy = 0;
    for (let bin = BAND_EDGES[band]; bin < BAND_EDGES[band + 1]; bin++) energy += spectrum[bin];
    output[band] = 10 * Math.log10(energy + 1e-15);
  }
}

function movingAverage(values, width) {
  const count = values.length;
  const half = width >> 1;
  const at = (i) => values[i < 0 ? 0 : i >= count ? count - 1 : i];
  const result = new Float32Array(count);
  let sum = 0;
  for (let i = -half; i < width - half; i++) sum += at(i);
  for (let i = 0; i < count; i++) {
    result[i] = sum / width;
    sum += at(i + width - half) - at(i - half);
  }
  return result;
}

function standardize(values) {
  let average = 0;
  for (const value of values) average += value;
  average /= values.length;
  let variance = 0;
  for (const value of values) variance += (value - average) ** 2;
  const deviation = Math.sqrt(variance / values.length) || 1;
  return values.map((value) => (value - average) / deviation);
}

function removeLocalLevel(values) {
  const level = movingAverage(values, toFrames(40));
  return standardize(values.map((value, i) => value - level[i]));
}

const rootOf = (value) => Math.sqrt(Math.max(0, value));

function extractFeatures(bandEnergy) {
  const frameCount = bandEnergy.length / BAND_COUNT;
  const loudness = [];
  const modulation = [];
  const sustained = [];
  for (let band = 0; band < BAND_COUNT; band++) {
    let energy = new Float32Array(frameCount);
    let peak = -Infinity;
    for (let i = 0; i < frameCount; i++) {
      energy[i] = bandEnergy[i * BAND_COUNT + band];
      if (energy[i] > peak) peak = energy[i];
    }
    energy = energy.map((value) => Math.max(value, peak - 90));

    const smooth = movingAverage(energy, 5);
    const local = movingAverage(smooth, toFrames(20));
    const squared = smooth.map((value, i) => (value - local[i]) ** 2);
    const spread = movingAverage(squared, toFrames(20)).map((value) => rootOf(value) + 2);
    loudness.push(standardize(smooth.map((value, i) => (value - local[i]) / spread[i])));

    if (band > 0 && band < BAND_COUNT - 1) {
      const short = movingAverage(energy, 15);
      const variation = movingAverage(
        energy.map((value, i) => (value - short[i]) ** 2),
        15,
      );
      modulation.push(standardize(variation.map(rootOf)));
    }
    sustained.push(standardize(movingAverage(energy, 31).map((value, i) => (value - local[i]) / spread[i])));
  }
  return [...loudness, ...modulation, ...sustained];
}

function guessSpeechCurve(features) {
  const total = new Float32Array(features[0].length);
  for (let band = FIRST_SPEECH_BAND; band <= LAST_SPEECH_BAND; band++) {
    features[band].forEach((value, i) => {
      total[i] += value;
    });
  }
  return removeLocalLevel(movingAverage(total, 7));
}

function learnSpeechCurve(features, spans) {
  const frameCount = features[0].length;
  const size = features.length;
  const sampleStep = 3;
  const isSpoken = new Uint8Array(frameCount);
  for (const [start, end] of spans) {
    isSpoken.fill(1, Math.max(0, Math.floor(start / FRAME_SECONDS)), Math.max(0, Math.floor(end / FRAME_SECONDS)));
  }
  const spokenShare = isSpoken.reduce((sum, value) => sum + value, 0) / frameCount;

  const system = features.map(() => new Float64Array(size + 1));
  for (let row = 0; row < size; row++) {
    const left = features[row];
    for (let column = row; column < size; column++) {
      const right = features[column];
      let product = 0;
      for (let i = 0; i < frameCount; i += sampleStep) product += left[i] * right[i];
      system[row][column] = product;
      system[column][row] = product;
    }
    system[row][row] += 50;
    let target = 0;
    for (let i = 0; i < frameCount; i += sampleStep) target += left[i] * (isSpoken[i] - spokenShare);
    system[row][size] = target;
  }
  for (let pivot = 0; pivot < size; pivot++) {
    for (let row = 0; row < size; row++) {
      if (row === pivot) continue;
      const factor = system[row][pivot] / system[pivot][pivot];
      for (let column = pivot; column <= size; column++) system[row][column] -= factor * system[pivot][column];
    }
  }

  const curve = new Float32Array(frameCount);
  features.forEach((feature, i) => {
    const weight = system[i][size] / system[i][i];
    for (let frame = 0; frame < frameCount; frame++) curve[frame] += weight * feature[frame];
  });
  return removeLocalLevel(curve);
}
