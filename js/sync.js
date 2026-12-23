const SUBTITLE_LEAD = 0.1;
const MINIMUM_FIT = 0.56;
const SPEECH_CURVE_KEY = 'speech-curve';
const SPEECH_CURVE_SCALE = 24;
const MAX_UNDO_STEPS = 100;

const session = {
  videoFile: null,
  subtitleName: '',
  subtitleId: '',
  cues: [],
};
let points = [];
let baseOffset = 0;
let audioSync = null;
let speechCurve = null;
let analyzedAudio = null;
let activeAnalysis = null;
let undoStack = [];
let timeline = buildPointMap([], [], 0);

const adjustmentKey = () =>
  session.videoFile && session.subtitleId
    ? `adjustment|${session.videoFile.name}|${session.videoFile.size}|${session.subtitleId}`
    : null;

const cueSpans = () => session.cues.map((cue) => [cue.start / 1000, cue.end / 1000]);

function nearestCue(fileMs) {
  return session.cues.reduce(
    (best, cue) => (!best || Math.abs(cue.start - fileMs) < Math.abs(best.start - fileMs) ? cue : best),
    null,
  );
}

const pinnedOffsets = () =>
  new Map(points.map((point) => [nearestCue(point.fileMs).index, (point.videoMs - baseOffset - point.fileMs) / 1000]));

const quantizeCurveValue = (value) => Math.max(0, Math.min(255, Math.round(value * SPEECH_CURVE_SCALE) + 128));
const restoreCurveValue = (byte) => (byte - 128) / SPEECH_CURVE_SCALE;

function loadSpeechCurve() {
  const saved = storage.getJson(SPEECH_CURVE_KEY);
  if (!saved || saved.id !== adjustmentKey()) return null;
  return Float32Array.from(atob(saved.data), (character) => restoreCurveValue(character.charCodeAt(0)));
}

function saveSpeechCurve(curve) {
  let data = '';
  for (const value of curve) data += String.fromCharCode(quantizeCurveValue(value));
  storage.setJson(SPEECH_CURVE_KEY, { id: adjustmentKey(), data: btoa(data) });
}

function spreadCorrections(offsets, pins) {
  const corrections = [...pins]
    .map(([index, offset]) => ({ start: session.cues[index].start, error: offset - offsets[index] }))
    .sort((a, b) => a.start - b.start);
  if (!corrections.length) return [...offsets];
  return offsets.map((offset, i) => {
    const { start } = session.cues[i];
    const nextIndex = corrections.findIndex((correction) => correction.start >= start);
    if (nextIndex < 0) return offset + corrections.at(-1).error;
    if (nextIndex === 0) return offset + corrections[0].error;
    const previous = corrections[nextIndex - 1];
    const next = corrections[nextIndex];
    const progress = (start - previous.start) / (next.start - previous.start);
    return offset + previous.error + (next.error - previous.error) * progress;
  });
}

function alignWithPins(pins) {
  const { rate, center, reach } = audioSync;
  const spans = cueSpans();
  const neededReach = [...pins].map(([i, pin]) => Math.abs(spans[i][0] * (1 - rate) + pin - center) + 5);
  const options = { rate, center, reach: Math.max(reach, ...neededReach), pins };
  return [...alignCues(speechCurve, spans, options).offsets].map((offset) => offset - SUBTITLE_LEAD);
}

function keepCueOrder(offsets, pins) {
  const starts = session.cues.map((cue) => cue.start / 1000);
  const shown = offsets.map((offset, i) => starts[i] + offset);
  const spacing = (i) => Math.min(0.1, starts[i] - starts[i - 1]);
  for (let i = shown.length - 1; i > 0; i--) {
    if (!pins.has(i - 1)) shown[i - 1] = Math.min(shown[i - 1], shown[i] - spacing(i));
  }
  for (let i = 1; i < shown.length; i++) {
    if (!pins.has(i)) shown[i] = Math.max(shown[i], shown[i - 1] + spacing(i));
  }
  return shown.map((time, i) => (pins.has(i) ? pins.get(i) : Math.round((time - starts[i]) * 1000) / 1000));
}

function buildAudioMap() {
  const pins = pinnedOffsets();
  const pinsKey = JSON.stringify([...pins]);
  if (audioSync.pinsKey !== pinsKey) {
    const offsets = speechCurve ? alignWithPins(pins) : spreadCorrections(audioSync.offsets, pins);
    audioSync = { ...audioSync, pinsKey, offsets: keepCueOrder(offsets, pins) };
  }
  const segments = session.cues.map((cue, i) => ({
    from: i ? cue.start : BEFORE_EVERYTHING,
    rate: 1,
    offset: audioSync.offsets[i] * 1000 + baseOffset,
  }));
  return { rate: audioSync.rate, jumps: 0, isDrifting: false, segments };
}

function retimeCues() {
  for (const cue of session.cues) {
    cue.shownStart = toVideoTime(timeline.segments, cue.start);
    cue.shownEnd = cue.shownStart + (cue.end - cue.start) * timeline.rate;
  }
  let next = null;
  for (const cue of session.cues.toReversed()) {
    const overlapsInFile = next && cue.end > next.start + 100;
    if (next && !overlapsInFile && cue.shownEnd > next.shownStart) cue.shownEnd = next.shownStart;
    cue.isHidden = cue.shownEnd - cue.shownStart < 50;
    if (!cue.isHidden) next = cue;
  }
}

function updateTimeline({ save = false } = {}) {
  timeline = audioSync ? buildAudioMap() : buildPointMap(points, session.cues, baseOffset);
  retimeCues();
  updateCueList();
  invalidateSubtitles();
  updateSyncStatus(true);
  byId('undo').disabled = !undoStack.length;
  const key = adjustmentKey();
  if (save && key) storage.setJson(key, { points, baseOffset, audioSync });
}

function restoreAdjustment() {
  stopAnalysis();
  undoStack = [];
  const saved = storage.getJson(adjustmentKey());
  points = saved?.points ?? [];
  baseOffset = saved?.baseOffset ?? 0;
  audioSync = saved?.audioSync?.offsets?.length === session.cues.length ? saved.audioSync : null;
  speechCurve = audioSync ? loadSpeechCurve() : null;
  updateTimeline();
}

function applyChange(change) {
  undoStack.push({ points, baseOffset, audioSync });
  if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  change();
  updateTimeline({ save: true });
}

function undoChange() {
  if (!undoStack.length) return;
  ({ points, baseOffset, audioSync } = undoStack.pop());
  updateTimeline({ save: true });
}

function resetAdjustment() {
  stopAnalysis();
  applyChange(() => {
    points = [];
    baseOffset = 0;
    audioSync = null;
  });
}

function addPoint(fileMs, videoMs) {
  const existing = points.find((point) => Math.abs(point.fileMs - fileMs) < 1);
  const others = points.filter(
    (point) => Math.abs(point.fileMs - fileMs) >= 1 && nearestCue(point.fileMs)?.start !== fileMs,
  );
  const consistent = others.filter((point) => point.fileMs < fileMs === point.videoMs < videoMs);
  const previous = consistent.findLast((point) => point.fileMs < fileMs);
  let accepted = existing?.accepted;
  if (!accepted || accepted.fileMs !== previous?.fileMs) {
    accepted = previous && {
      fileMs: previous.fileMs,
      rate: (toVideoTime(timeline.segments, fileMs) - previous.videoMs) / (fileMs - previous.fileMs),
    };
  }
  const isPlausible = accepted?.rate > 0.5 && accepted.rate < 2;
  points = [...consistent, { fileMs, videoMs, accepted: isPlausible ? accepted : undefined }].sort(
    (a, b) => a.fileMs - b.fileMs,
  );
  return others.length - consistent.length;
}

function markCue(cue) {
  const { rate, jumps } = timeline;
  let removedCount = 0;
  applyChange(() => {
    removedCount = addPoint(cue.start, video.currentTime * 1000);
  });
  if (audioSync) return 'Line fixed, neighbors realigned';
  if (removedCount) return 'Removed a conflicting sync point';
  if (timeline.rate !== rate && timeline.rate !== 1) return 'Subtitle speed corrected';
  if (timeline.jumps > jumps) return 'Fixed from this line onward';
  return 'Subtitles synced';
}

function removePoint(cue) {
  applyChange(() => {
    points = points.filter((point) => nearestCue(point.fileMs) !== cue);
    if (!points.length && !audioSync) baseOffset = 0;
  });
}

function shiftSubtitles(milliseconds) {
  applyChange(() => {
    if (audioSync) {
      baseOffset += milliseconds;
      points = points.map((point) => ({ ...point, videoMs: point.videoMs + milliseconds }));
    } else if (!points.length) {
      baseOffset += milliseconds;
    } else if (points.length === 1) {
      points = [{ fileMs: points[0].fileMs, videoMs: points[0].videoMs + milliseconds }];
    } else {
      const now = video.currentTime * 1000 + 1;
      const cue = session.cues.findLast((item) => !item.isHidden && item.shownStart <= now) ?? session.cues[0];
      addPoint(cue.start, cue.shownStart + milliseconds);
    }
  });
}

function nudgeSubtitles(milliseconds) {
  if (!session.cues.length) {
    flash('No subtitles loaded');
    return;
  }
  shiftSubtitles(milliseconds);
  flash(`Subtitles ${offsetInput.value} s`);
}

function currentShift() {
  const now = video.currentTime * 1000;
  return now - toFileTime(timeline.segments, now);
}

function describeSync(shift) {
  const parts = [];
  if (audioSync) parts.push('Synced to audio');
  if (points.length) parts.push(points.length > 1 ? `${points.length} sync points` : '1 sync point');
  if (timeline.rate !== 1) parts.push(`speed corrected by ${(Math.abs(timeline.rate - 1) * 100).toFixed(1)}%`);
  if (timeline.isDrifting) parts.push('drifting timing');
  if (timeline.jumps) parts.push(timeline.jumps > 1 ? `${timeline.jumps} jumps` : '1 jump');
  if (parts.length) return parts.join(' · ');
  if (!shift) return 'Original file timing';
  return `Subtitles appear ${formatSeconds(Math.abs(shift))} s ${shift > 0 ? 'later' : 'earlier'}`;
}

function updateSyncStatus(force = false) {
  if (document.activeElement === offsetInput && !force) return;
  const shift = Math.round(currentShift()) || 0;
  const isExact = timeline.rate === 1 && points.length < 2;
  const value = (shift > 0 ? '+' : '') + formatSeconds(isExact ? shift : Math.round(shift / 10) * 10);
  if (offsetInput.value !== value) offsetInput.value = value;
  if (!activeAnalysis) byId('audio-sync').textContent = audioSync ? 'Sync to audio again' : 'Sync to audio';
  byId('audio-sync').classList.toggle('button-primary', !audioSync);
  const status = describeSync(shift);
  if (byId('sync-status').textContent !== status) byId('sync-status').textContent = status;
}

function commitOffsetInput() {
  const text = offsetInput.value.trim().replace('−', '-').replace(',', '.');
  const difference = Number(text) * 1000 - currentShift();
  if (text && Number.isFinite(difference) && Math.abs(difference) > 5) shiftSubtitles(difference);
  else updateSyncStatus(true);
}

function stopAnalysis() {
  activeAnalysis = null;
}

function reportAnalysisError(error) {
  const reason = error instanceof AudioUnavailableError ? error.message : '';
  if (!reason) console.error('Audio analysis failed');
  const unsupported = [
    [/EAC3|ec-3/i, 'E-AC3'],
    [/DTS/i, 'DTS'],
    [/TRUEHD/i, 'TrueHD'],
  ].find(([pattern]) => pattern.test(reason))?.[1];
  if (unsupported) {
    showConversionNotice(
      `The audio track is ${unsupported}, which cannot be analyzed. This command converts only the audio and copies the video without quality loss. Run it in the video folder and open the new file:`,
      session.videoFile.name,
    );
  } else if (reason === 'missing') {
    showNotice('This video has no audio track.');
  } else {
    showNotice('The audio track could not be read. Manual sync still works.');
  }
}

async function syncToAudio() {
  if (activeAnalysis) {
    stopAnalysis();
    updateSyncStatus(true);
    return;
  }
  const { videoFile, cues } = session;
  if (!videoFile || !cues.length || !Number.isFinite(video.duration)) {
    flash('Open a video and subtitles first');
    return;
  }
  const analysis = Symbol('analysis');
  activeAnalysis = analysis;
  const isCurrent = () => activeAnalysis === analysis && videoFile === session.videoFile && cues === session.cues;
  const showProgress = (text) => {
    if (isCurrent()) byId('audio-sync').textContent = text;
  };
  const showListening = (progress) => {
    showProgress(`Listening… ${Math.floor(progress * 100)}% (click to stop)`);
    return isCurrent();
  };

  showListening(0);
  try {
    if (analyzedAudio?.file !== videoFile) {
      const bandEnergy = await readBandEnergy(videoFile, video.duration, showListening);
      if (!bandEnergy || !isCurrent()) return;
      analyzedAudio = { file: videoFile, bandEnergy };
    }
    let step = 0;
    showProgress('Matching lines…');
    await nextTask();
    const result = await alignToAudio(analyzedAudio.bandEnergy, cueSpans(), pinnedOffsets(), () => {
      step++;
      showProgress(`Matching lines… ${step * 10}%`);
    });
    if (!isCurrent()) return;
    stopAnalysis();
    speechCurve = result.curve.map((value) => restoreCurveValue(quantizeCurveValue(value)));
    saveSpeechCurve(speechCurve);
    applyChange(() => {
      const { rate, center, reach, offsets } = result;
      audioSync = { rate, center, reach, offsets: [...offsets] };
    });
    flash('Subtitles synced to audio');
    if (result.fit < MINIMUM_FIT) {
      showNotice(
        'The speech in this video barely matches these subtitles. Check that they belong to it. Undo restores the previous timing.',
      );
    }
  } catch (error) {
    if (isCurrent()) reportAnalysisError(error);
  } finally {
    if (activeAnalysis === analysis) stopAnalysis();
    if (!activeAnalysis) updateSyncStatus(true);
  }
}
