const SUBTITLE_LEAD = 0.1;
const MINIMUM_FIT = 0.56;
const SPEECH_CURVE_KEY = 'speech-curve';
const SPEECH_CURVE_SCALE = 24;
const MAX_UNDO_STEPS = 100;
const MAX_SAVED_CURVES = 2;
const DOUBT_LIMIT = 0.8;

let analyzedAudio = null;
let activeAnalysis = null;

const adjustmentKey = () =>
  session.videoFile && track.id ? `adjustment|${session.videoFile.name}|${session.videoFile.size}|${track.id}` : null;

const cueSpans = () => track.cues.map((cue) => [cue.start / 1000, cue.end / 1000]);

function nearestCue(fileMs) {
  return track.cues.reduce(
    (best, cue) => (!best || Math.abs(cue.start - fileMs) < Math.abs(best.start - fileMs) ? cue : best),
    null,
  );
}

const pinnedOffsets = () =>
  new Map(
    track.points.map((point) => [
      nearestCue(point.fileMs).index,
      (point.videoMs - track.baseOffset - point.fileMs) / 1000,
    ]),
  );

const quantizeCurveValue = (value) => Math.max(0, Math.min(255, Math.round(value * SPEECH_CURVE_SCALE) + 128));
const restoreCurveValue = (byte) => (byte - 128) / SPEECH_CURVE_SCALE;

const savedCurves = () => [storage.getJson(SPEECH_CURVE_KEY) ?? []].flat();

function loadSpeechCurve() {
  const saved = savedCurves().find((curve) => curve.id === adjustmentKey());
  if (!saved) return null;
  return Float32Array.from(atob(saved.data), (character) => restoreCurveValue(character.charCodeAt(0)));
}

function saveSpeechCurve(curve) {
  let data = '';
  for (const value of curve) data += String.fromCharCode(quantizeCurveValue(value));
  const id = adjustmentKey();
  const others = savedCurves().filter((saved) => saved.id !== id);
  storage.setJson(SPEECH_CURVE_KEY, [{ id, data: btoa(data) }, ...others].slice(0, MAX_SAVED_CURVES));
}

function spreadCorrections(offsets, pins) {
  const corrections = [...pins]
    .map(([index, offset]) => ({ start: track.cues[index].start, error: offset - offsets[index] }))
    .sort((a, b) => a.start - b.start);
  if (!corrections.length) return [...offsets];
  return offsets.map((offset, i) => {
    const { start } = track.cues[i];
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
  const { rate, center, reach } = track.audioSync;
  const spans = cueSpans();
  const neededReach = [...pins].map(([i, pin]) => Math.abs(spans[i][0] * (1 - rate) + pin - center) + 5);
  const alignment = alignCues(track.speechCurve, spans, {
    rate,
    center,
    reach: Math.max(reach, ...neededReach),
    pins,
  });
  const doubt = estimateDoubt(track.speechCurve, spans, alignment, pins);
  return {
    offsets: [...alignment.offsets].map((offset) => offset - SUBTITLE_LEAD),
    doubtful: [...doubt.keys()].filter((i) => doubt[i] > DOUBT_LIMIT && !pins.has(i)),
  };
}

function keepCueOrder(offsets, pins) {
  const starts = track.cues.map((cue) => cue.start / 1000);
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
  const isDoubtMissing = track.speechCurve && !track.audioSync.doubtful;
  if (track.audioSync.pinsKey !== pinsKey || isDoubtMissing) {
    const { offsets, doubtful } = track.speechCurve
      ? alignWithPins(pins)
      : {
          offsets: spreadCorrections(track.audioSync.offsets, pins),
          doubtful: (track.audioSync.doubtful ?? []).filter((i) => !pins.has(i)),
        };
    track.audioSync = { ...track.audioSync, pinsKey, doubtful, offsets: keepCueOrder(offsets, pins) };
  }
  const segments = track.cues.map((cue, i) => ({
    from: i ? cue.start : BEFORE_EVERYTHING,
    rate: 1,
    offset: track.audioSync.offsets[i] * 1000 + track.baseOffset,
  }));
  return { rate: track.audioSync.rate, jumps: 0, isDrifting: false, segments };
}

function retimeCues() {
  const { doubtful = [], confirmed = [] } = track.audioSync ?? {};
  const openDoubts = new Set(doubtful.filter((i) => !confirmed.includes(i)));
  for (const cue of track.cues) {
    cue.isDoubtful = openDoubts.has(cue.index);
    cue.shownStart = toVideoTime(track.timeline.segments, cue.start);
    cue.shownEnd = cue.shownStart + (cue.end - cue.start) * track.timeline.rate;
  }
  let next = null;
  for (const cue of track.cues.toReversed()) {
    const overlapsInFile = next && cue.end > next.start + 100;
    if (next && !overlapsInFile && cue.shownEnd > next.shownStart) cue.shownEnd = next.shownStart;
    cue.isHidden = cue.shownEnd - cue.shownStart < 50;
    if (!cue.isHidden) next = cue;
  }
}

function retimeTrack() {
  track.timeline = track.audioSync ? buildAudioMap() : buildPointMap(track.points, track.cues, track.baseOffset);
  retimeCues();
}

function updateTimeline({ save = false } = {}) {
  retimeTrack();
  updateCueList();
  updateReview();
  invalidateSubtitles();
  updateSyncStatus(true);
  byId('undo').disabled = !track.undoStack.length;
  const key = adjustmentKey();
  const { points, baseOffset, audioSync } = track;
  if (save && key) storage.setJson(key, { points, baseOffset, audioSync });
}

function loadAdjustment() {
  const saved = storage.getJson(adjustmentKey());
  const hasMatchingOffsets = saved?.audioSync?.offsets?.length === track.cues.length;
  track.undoStack = [];
  track.points = saved?.points ?? [];
  track.baseOffset = saved?.baseOffset ?? 0;
  track.audioSync = hasMatchingOffsets ? saved.audioSync : null;
  track.speechCurve = track.audioSync ? loadSpeechCurve() : null;
  retimeTrack();
}

function restoreAdjustments() {
  stopAnalysis();
  const activeTrack = track;
  for (const target of session.tracks) {
    track = target;
    loadAdjustment();
  }
  track = activeTrack;
  updateTimeline();
}

function applyChange(change) {
  const { points, baseOffset, audioSync } = track;
  track.undoStack.push({ points, baseOffset, audioSync });
  if (track.undoStack.length > MAX_UNDO_STEPS) track.undoStack.shift();
  change();
  updateTimeline({ save: true });
}

function undoChange() {
  if (!track.undoStack.length) return;
  Object.assign(track, track.undoStack.pop());
  updateTimeline({ save: true });
}

function resetAdjustment() {
  stopAnalysis();
  applyChange(() => {
    track.points = [];
    track.baseOffset = 0;
    track.audioSync = null;
  });
}

function addPoint(fileMs, videoMs) {
  const existing = track.points.find((point) => Math.abs(point.fileMs - fileMs) < 1);
  const others = track.points.filter(
    (point) => Math.abs(point.fileMs - fileMs) >= 1 && nearestCue(point.fileMs)?.start !== fileMs,
  );
  const consistent = others.filter((point) => point.fileMs < fileMs === point.videoMs < videoMs);
  const previous = consistent.findLast((point) => point.fileMs < fileMs);
  let accepted = existing?.accepted;
  if (!accepted || accepted.fileMs !== previous?.fileMs) {
    accepted = previous && {
      fileMs: previous.fileMs,
      rate: (toVideoTime(track.timeline.segments, fileMs) - previous.videoMs) / (fileMs - previous.fileMs),
    };
  }
  const isPlausible = accepted?.rate > 0.5 && accepted.rate < 2;
  track.points = [...consistent, { fileMs, videoMs, accepted: isPlausible ? accepted : undefined }].sort(
    (a, b) => a.fileMs - b.fileMs,
  );
  return others.length - consistent.length;
}

function markCue(cue) {
  const { rate, jumps } = track.timeline;
  let removedCount = 0;
  applyChange(() => {
    removedCount = addPoint(cue.start, video.currentTime * 1000);
  });
  if (track.audioSync) return 'Line fixed, neighbors realigned';
  if (removedCount) return 'Removed a conflicting sync point';
  if (track.timeline.rate !== rate && track.timeline.rate !== 1) return 'Subtitle speed corrected';
  if (track.timeline.jumps > jumps) return 'Fixed from this line onward';
  return 'Subtitles synced';
}

function removePoint(cue) {
  applyChange(() => {
    track.points = track.points.filter((point) => nearestCue(point.fileMs) !== cue);
    if (!track.points.length && !track.audioSync) track.baseOffset = 0;
  });
}

function shiftSubtitles(milliseconds) {
  applyChange(() => {
    if (track.audioSync) {
      track.baseOffset += milliseconds;
      track.points = track.points.map((point) => ({ ...point, videoMs: point.videoMs + milliseconds }));
    } else if (!track.points.length) {
      track.baseOffset += milliseconds;
    } else if (track.points.length === 1) {
      track.points = [{ fileMs: track.points[0].fileMs, videoMs: track.points[0].videoMs + milliseconds }];
    } else {
      const now = video.currentTime * 1000 + 1;
      const cue = track.cues.findLast((item) => !item.isHidden && item.shownStart <= now) ?? track.cues[0];
      addPoint(cue.start, cue.shownStart + milliseconds);
    }
  });
}

function nudgeSubtitles(milliseconds) {
  if (!track.cues.length) {
    flash('No subtitles loaded');
    return;
  }
  shiftSubtitles(milliseconds);
  flash(`Subtitles ${offsetInput.value} s`);
}

function currentShift() {
  const now = video.currentTime * 1000;
  return now - toFileTime(track.timeline.segments, now);
}

function describeSync(shift) {
  const parts = [];
  if (track.audioSync) parts.push('Synced to audio');
  if (track.points.length) parts.push(track.points.length > 1 ? `${track.points.length} sync points` : '1 sync point');
  if (track.timeline.rate !== 1)
    parts.push(`speed corrected by ${(Math.abs(track.timeline.rate - 1) * 100).toFixed(1)}%`);
  if (track.timeline.isDrifting) parts.push('drifting timing');
  if (track.timeline.jumps) parts.push(track.timeline.jumps > 1 ? `${track.timeline.jumps} jumps` : '1 jump');
  if (parts.length) return parts.join(' · ');
  if (!shift) return 'Original file timing';
  return `Subtitles appear ${formatSeconds(Math.abs(shift))} s ${shift > 0 ? 'later' : 'earlier'}`;
}

function updateSyncStatus(force = false) {
  if (document.activeElement === offsetInput && !force) return;
  const shift = Math.round(currentShift()) || 0;
  const isExact = track.timeline.rate === 1 && track.points.length < 2;
  const value = (shift > 0 ? '+' : '') + formatSeconds(isExact ? shift : Math.round(shift / 10) * 10);
  if (offsetInput.value !== value) offsetInput.value = value;
  if (!activeAnalysis) byId('audio-sync').textContent = track.audioSync ? 'Sync to audio again' : 'Sync to audio';
  byId('audio-sync').classList.toggle('button-primary', !track.audioSync);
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
  const { videoFile } = session;
  const { cues } = track;
  if (!videoFile || !cues.length || !Number.isFinite(video.duration)) {
    flash('Open a video and subtitles first');
    return;
  }
  const analysis = Symbol('analysis');
  activeAnalysis = analysis;
  const isCurrent = () => activeAnalysis === analysis && videoFile === session.videoFile && cues === track.cues;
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
    track.speechCurve = result.curve.map((value) => restoreCurveValue(quantizeCurveValue(value)));
    saveSpeechCurve(track.speechCurve);
    applyChange(() => {
      const { rate, center, reach, offsets } = result;
      track.audioSync = { rate, center, reach, offsets: [...offsets] };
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
