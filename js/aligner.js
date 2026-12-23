const OFFSET_STEP = 0.05;
const OFFSET_REACH = 60;
const DRIFT_PENALTY = 100;
const PIN_PENALTY = 2000;
const LEARNING_ROUNDS = 5;
const ALIGNMENT_RATES = [1, 25 / 24, 24 / 25, 25 / 23.976, 23.976 / 25];

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

function createCurveIntegral(curve) {
  const count = curve.length;
  const cumulative = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) cumulative[i + 1] = cumulative[i] + curve[i];
  return (seconds) => {
    const frame = (seconds / FRAME_SECONDS) | 0;
    return cumulative[frame < 0 ? 0 : frame > count ? count : frame];
  };
}

function alignCues(curve, spans, { rate = 1, center = 0, reach = OFFSET_REACH, pins } = {}) {
  const integralAt = createCurveIntegral(curve);
  const offsetCount = Math.round((2 * reach) / OFFSET_STEP) + 1;
  const lowest = center - reach;
  const previousChoice = new Int16Array(spans.length * offsetCount);
  const choices = new Int32Array(offsetCount);
  let scores = new Float64Array(offsetCount);
  let moved = new Float64Array(offsetCount);

  for (let i = 0; i < spans.length; i++) {
    const start = spans[i][0] * rate;
    const end = start + (spans[i][1] - spans[i][0]) * rate;
    const pin = pins?.get(i);
    if (i) {
      const gap = Math.max(0.3, spans[i][0] - spans[i - 1][0]);
      const stepCost = (DRIFT_PENALTY * OFFSET_STEP) / Math.sqrt(gap);
      let source = 0;
      for (let j = 0; j < offsetCount; j++) {
        if (scores[j] >= scores[source] - stepCost * (j - source)) source = j;
        choices[j] = source;
        moved[j] = scores[source] - stepCost * (j - source);
      }
      source = offsetCount - 1;
      for (let j = offsetCount - 1; j >= 0; j--) {
        if (scores[j] >= scores[source] - stepCost * (source - j)) source = j;
        const score = scores[source] - stepCost * (source - j);
        if (score > moved[j]) {
          moved[j] = score;
          choices[j] = source;
        }
      }
      previousChoice.set(choices, i * offsetCount);
      [scores, moved] = [moved, scores];
    }
    for (let j = 0; j < offsetCount; j++) {
      const offset = lowest + j * OFFSET_STEP;
      scores[j] += integralAt(end + offset) - integralAt(start + offset);
      if (pin !== undefined) scores[j] -= PIN_PENALTY * Math.abs(start + offset - spans[i][0] - pin);
    }
  }

  let choice = 0;
  for (let j = 1; j < offsetCount; j++) if (scores[j] > scores[choice]) choice = j;
  const score = scores[choice];
  const offsets = new Float64Array(spans.length);
  for (let i = spans.length - 1; i >= 0; i--) {
    offsets[i] = spans[i][0] * rate + lowest + choice * OFFSET_STEP - spans[i][0];
    if (i) choice = previousChoice[i * offsetCount + choice];
  }
  return { score, offsets, rate, center, reach };
}

function findGlobalOffset(curve, spans, rate) {
  const integralAt = createCurveIntegral(curve);
  let best = 0;
  let bestScore = -Infinity;
  for (let offset = -400; offset <= 400; offset += 0.2) {
    let score = 0;
    for (const [start, end] of spans) score += integralAt(end * rate + offset) - integralAt(start * rate + offset);
    if (score > bestScore) {
      bestScore = score;
      best = offset;
    }
  }
  return Math.round(best);
}

function measureFit(curve, spans, offsets) {
  let total = 0;
  let frames = 0;
  spans.forEach(([start, end], i) => {
    const first = Math.max(0, Math.floor((start + offsets[i]) / FRAME_SECONDS));
    const last = Math.min(curve.length, Math.floor((end + offsets[i]) / FRAME_SECONDS));
    for (let frame = first; frame < last; frame++) {
      total += curve[frame];
      frames++;
    }
  });
  return total / (frames || 1);
}

async function alignToAudio(bandEnergy, spans, pins, onProgress = () => {}) {
  const features = extractFeatures(bandEnergy);
  let curve = guessSpeechCurve(features);
  let best = null;
  await nextTask();

  for (const rate of ALIGNMENT_RATES) {
    for (const center of new Set([0, findGlobalOffset(curve, spans, rate)])) {
      const isPinUnreachable = [...pins].some(
        ([i, pin]) => Math.abs(spans[i][0] * (1 - rate) + pin - center) > OFFSET_REACH - 1,
      );
      if (isPinUnreachable) continue;
      const candidate = alignCues(curve, spans, { rate, center, pins });
      if (!best || candidate.score > best.score * 1.03) best = candidate;
      await nextTask();
    }
    onProgress();
  }

  const farthestPin = Math.max(0, ...[...pins.values()].map(Math.abs));
  const options = best
    ? { rate: best.rate, center: best.center, reach: best.reach, pins }
    : { rate: 1, center: 0, reach: OFFSET_REACH + farthestPin, pins };
  best ??= alignCues(curve, spans, options);

  for (let round = 0; round < LEARNING_ROUNDS; round++) {
    const { offsets } = best;
    curve = learnSpeechCurve(
      features,
      spans.map(([start, end], i) => [start + offsets[i], end + offsets[i]]),
    );
    await nextTask();
    best = alignCues(curve, spans, options);
    onProgress();
    await nextTask();
  }
  return { ...best, curve, fit: measureFit(curve, spans, best.offsets) };
}
