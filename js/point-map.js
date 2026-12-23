const KNOWN_RATES = [1, 1.001, 1 / 1.001, 25 / 24, 24 / 25, 25 / 23.976, 23.976 / 25];
const BEFORE_EVERYTHING = -1e12;

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function fitLine(points) {
  const meanFile = mean(points.map((point) => point.fileMs));
  const meanVideo = mean(points.map((point) => point.videoMs));
  const covariance = points.reduce((sum, p) => sum + (p.fileMs - meanFile) * (p.videoMs - meanVideo), 0);
  const variance = points.reduce((sum, p) => sum + (p.fileMs - meanFile) ** 2, 0);
  const residuals = (slope) => points.map((p) => p.videoMs - meanVideo - slope * (p.fileMs - meanFile));
  return { slope: covariance / variance, residuals };
}

function minimumSpan(rate, pointCount) {
  if (rate === 1) return 0;
  if (Math.abs(rate - 1) > 0.01) return pointCount > 2 ? 35000 : 100000;
  return 300000;
}

function findSingleLineRate(points, span) {
  const line = fitLine(points);
  const candidates = KNOWN_RATES.map((rate) => ({
    rate,
    penalty: rate === 1 ? 0 : 40,
    needed: minimumSpan(rate, points.length),
  }));
  if (points.length > 3 && line.slope > 0.9 && line.slope < 1.1) {
    candidates.push({ rate: line.slope, penalty: 100, needed: 120000 });
  }
  let best = null;
  for (const { rate, penalty, needed } of candidates) {
    if (span < needed) continue;
    const residuals = line.residuals(rate);
    const score = Math.sqrt(mean(residuals.map((value) => value * value))) + penalty;
    if (Math.max(...residuals.map(Math.abs)) <= 300 && (!best || score < best.score)) best = { rate, score };
  }
  return best?.rate ?? null;
}

function findTrendRate(points, span) {
  if (points.length <= 4 || span < 300000) return null;
  const spreadAt = (rate) => {
    const offsets = points.map((p) => p.videoMs - rate * p.fileMs).sort((a, b) => a - b);
    const median = offsets[points.length >> 1];
    return mean(offsets.map((offset) => Math.abs(offset - median)));
  };
  const [best] = KNOWN_RATES.slice(1)
    .map((rate) => ({ rate, spread: spreadAt(rate) }))
    .sort((a, b) => a.spread - b.spread);
  return best.spread <= 1500 && best.spread < spreadAt(1) * 0.35 ? best.rate : null;
}

function findIntervalRate(points) {
  let best = null;
  for (const rate of KNOWN_RATES) {
    let cost = rate === 1 ? 0 : 150;
    let supportedSpan = 0;
    let supportingPoints = 1;
    for (let i = 1; i < points.length; i++) {
      const distance = points[i].fileMs - points[i - 1].fileMs;
      const error = Math.abs(points[i].videoMs - points[i - 1].videoMs - rate * distance);
      cost += Math.min(error, 1500);
      if (error <= 350) {
        supportedSpan += distance;
        supportingPoints++;
      }
    }
    if (rate !== 1 && supportedSpan < minimumSpan(rate, supportingPoints)) continue;
    if (!best || cost < best.cost) best = { rate, cost };
  }
  return best.rate;
}

function findRate(points) {
  if (points.length < 2) return 1;
  const span = points.at(-1).fileMs - points[0].fileMs;
  return findSingleLineRate(points, span) ?? findTrendRate(points, span) ?? findIntervalRate(points);
}

function findTrailingRate(points, globalRate) {
  let best = null;
  for (let first = points.length - 4; first >= 0; first--) {
    const recent = points.slice(first);
    const span = recent.at(-1).fileMs - recent[0].fileMs;
    if (span < 90000) continue;
    const { slope, residuals } = fitLine(recent);
    if (Math.max(...residuals(slope).map(Math.abs)) > 250) break;
    if (slope > 0.9 && slope < 1.1 && Math.abs(slope - globalRate) * span > 800) best = { rate: slope, span };
  }
  return best;
}

const toleranceFor = (distance) => (distance < 60000 ? 150 : 400);

function detectDrift(points, rate) {
  const intervals = points.slice(1).map((point, i) => ({
    file: point.fileMs - points[i].fileMs,
    video: point.videoMs - points[i].videoMs,
  }));
  const deviating = intervals.filter(({ file, video }) => Math.abs(video - rate * file) > toleranceFor(file)).length;
  const distances = intervals.map(({ file }) => file).sort((a, b) => a - b);
  const medianDistance = distances[distances.length >> 1];
  return {
    isDrifting: deviating >= 4 && deviating >= intervals.length * 0.5,
    minimumDistance: medianDistance >= 60000 ? 60000 : 150000,
  };
}

function buildPointMap(points, cues, baseOffset) {
  if (!points.length) {
    return {
      rate: 1,
      jumps: 0,
      isDrifting: false,
      segments: [{ from: BEFORE_EVERYTHING, rate: 1, offset: baseOffset }],
    };
  }
  const rate = findRate(points);
  const drift = detectDrift(points, rate);
  const segments = [];
  let jumps = 0;
  const addSegment = (from, slope, anchor) =>
    segments.push({ from, rate: slope, offset: anchor.videoMs - slope * anchor.fileMs });

  addSegment(BEFORE_EVERYTHING, rate, points[0]);
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const current = points[i];
    const fileDistance = current.fileMs - previous.fileMs;
    const videoDistance = current.videoMs - previous.videoMs;
    const tolerance = toleranceFor(fileDistance);
    const slope = videoDistance / fileDistance;

    let intervalRate = rate;
    if (Math.abs(videoDistance - rate * fileDistance) > tolerance) {
      const wasAccepted = current.accepted?.fileMs === previous.fileMs;
      const isClose = (candidate) => Math.abs(videoDistance - candidate * fileDistance) <= 700;
      intervalRate = wasAccepted ? current.accepted.rate : ([rate, 1].find(isClose) ?? rate);
    }
    const error = videoDistance - intervalRate * fileDistance;
    const followsDrift = drift.isDrifting && fileDistance >= drift.minimumDistance && Math.abs(slope - rate) < 0.15;
    if (Math.abs(error) <= tolerance || followsDrift) {
      addSegment(previous.fileMs, slope, previous);
      continue;
    }

    jumps++;
    addSegment(previous.fileMs, intervalRate, previous);
    if (error < 0 && error >= -3000) {
      let anchor = previous;
      for (const cue of cues) {
        if (cue.start <= previous.fileMs) continue;
        if (cue.start >= current.fileMs) break;
        const videoMs = previous.videoMs + intervalRate * (cue.start - previous.fileMs);
        if (videoMs > current.videoMs - 250) break;
        anchor = { fileMs: cue.start, videoMs };
      }
      if (anchor === previous) segments.pop();
      const squeezed = (current.videoMs - anchor.videoMs) / (current.fileMs - anchor.fileMs);
      addSegment(anchor.fileMs, squeezed, anchor);
    }
  }

  const last = points.at(-1);
  const trailing = findTrailingRate(points, rate);
  addSegment(last.fileMs, trailing?.rate ?? rate, last);
  if (trailing) {
    const fileMs = last.fileMs + trailing.span;
    addSegment(fileMs, rate, { fileMs, videoMs: last.videoMs + trailing.span * trailing.rate });
  }
  return { rate, jumps, isDrifting: drift.isDrifting, segments };
}

function segmentAt(segments, fileMs) {
  let low = 0;
  let high = segments.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (segments[middle].from <= fileMs) low = middle;
    else high = middle - 1;
  }
  return segments[low];
}

function toVideoTime(segments, fileMs) {
  const segment = segmentAt(segments, fileMs);
  return fileMs * segment.rate + segment.offset;
}

function toFileTime(segments, videoMs) {
  const index = segments.findLastIndex((segment) => segment.from * segment.rate + segment.offset <= videoMs);
  const segment = segments[Math.max(0, index)];
  const next = segments[index + 1];
  const fileMs = (videoMs - segment.offset) / segment.rate;
  return next ? Math.min(fileMs, next.from - 1) : fileMs;
}
