const SKIP_SECONDS = 5;
const LONG_SKIP_SECONDS = 10;
const IDLE_DELAY = 2600;
const DEFAULT_FRAME_DURATION = 1 / 24;
const seekBar = byId('seek-bar');
const volumeBar = byId('volume-bar');

const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 4.5v15l12-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path stroke-width="4" stroke-linecap="butt" d="M8 4.5v15M16 4.5v15"/></svg>',
  sound:
    '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/></svg>',
  muted: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5"/></svg>',
};

let idleTimer = 0;
let renderedSubtitles = null;
let lastTime = -1;
let lastShownTime = -1;
let lastControlsUpdate = 0;
let lastAnimationFrame = 0;
let frameDuration = DEFAULT_FRAME_DURATION;
let displayedFrameTime = null;
let frameIntervals = [];
let pendingFrameTime = null;
let positionSavedAt = 0;
let audioCheckedFor = null;

const VOLUME_KEY = 'volume';
const positionKey = () => `position|${session.videoFile.name}|${session.videoFile.size}`;

function togglePlayback(shouldPlay = video.paused) {
  if (shouldPlay) video.play().catch(() => {});
  else video.pause();
}

function seekTo(seconds) {
  video.currentTime = Math.min(Math.max(0, seconds), video.duration || 0);
  wakeControls();
}

function skipBy(seconds) {
  seekTo(video.currentTime + seconds);
  flash(`${seconds > 0 ? '+' : '−'}${Math.abs(seconds)} s`);
}

function trackFrame(_, metadata) {
  if (displayedFrameTime !== null && !video.paused) {
    const interval = metadata.mediaTime - displayedFrameTime;
    if (interval > 0.004 && interval < 0.11) {
      frameIntervals = [...frameIntervals.slice(-59), interval];
      if (frameIntervals.length >= 8) {
        const median = frameIntervals.toSorted((a, b) => a - b)[frameIntervals.length >> 1];
        frameDuration = mean(frameIntervals.filter((value) => Math.abs(value - median) < 0.0025));
      }
    }
  }
  displayedFrameTime = metadata.mediaTime;
  video.requestVideoFrameCallback(trackFrame);
}

function stepFrame(direction) {
  video.pause();
  const isFrameKnown = displayedFrameTime !== null && Math.abs(displayedFrameTime - video.currentTime) < 0.2;
  const current = pendingFrameTime ?? (isFrameKnown ? displayedFrameTime : video.currentTime);
  pendingFrameTime = Math.max(0, current + direction * frameDuration);
  seekTo(pendingFrameTime + frameDuration * 0.2);
  flash(direction < 0 ? '−1 frame' : '+1 frame');
}

function changeVolume(volume) {
  const isLouder = volume > video.volume;
  video.volume = Math.min(1, Math.max(0, volume));
  if (isLouder) video.muted = false;
  else if (!video.volume) video.muted = true;
  flash(`Volume ${Math.round(video.volume * 100)}%`);
}

function toggleMute() {
  video.muted = !video.muted;
  if (!video.muted && !video.volume) video.volume = 0.5;
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}

function wakeControls() {
  if (stage.classList.contains('is-idle')) {
    stage.classList.remove('is-idle');
    lastTime = -1;
    lastShownTime = -1;
  }
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!video.paused && !byId('controls').matches(':hover')) stage.classList.add('is-idle');
  }, IDLE_DELAY);
}

function updateButtons() {
  byId('play').innerHTML = video.paused ? ICONS.play : ICONS.pause;
  byId('mute').innerHTML = video.muted ? ICONS.muted : ICONS.sound;
  const volume = video.muted ? 0 : video.volume;
  volumeBar.value = volume;
  volumeBar.style.setProperty('--progress', `${volume * 100}%`);
}

function invalidateSubtitles() {
  renderedSubtitles = null;
}

const findActiveCues = (cues, videoMs) =>
  cues.filter((cue) => !cue.isHidden && cue.shownStart <= videoMs && videoMs < cue.shownEnd);

function renderSubtitles(first, second, isPreviewing) {
  const isSecondOnTop = resolveStyle(appearance.preset).second === 'top';
  const preview = [{ raw: 'Sample subtitle\nwith two lines' }];
  const secondPreview = session.tracks[1].cues.length ? [{ raw: 'Second subtitle' }] : [];
  const top = first.filter((cue) => cue.isTop);
  const bottom = isPreviewing ? preview : first.filter((cue) => !cue.isTop);
  const secondLine = { cues: isPreviewing ? secondPreview : second, isSecond: true };
  renderCues(byId('subtitles-top'), [{ cues: top }, ...(isSecondOnTop ? [secondLine] : [])]);
  renderCues(byId('subtitles-bottom'), [...(isSecondOnTop ? [] : [secondLine]), { cues: bottom }]);
}

function updateSubtitles(videoMs) {
  const [first, second] = session.tracks.map(({ cues }) => findActiveCues(cues, videoMs));
  const isAppearanceOpen = !byId('panel').hidden && !byId('appearance-tab-panel').hidden;
  const isPreviewing = isAppearanceOpen && !first.length && !second.length;
  const describe = (cues) => cues.map((cue) => cue.index).join();
  const key = `${describe(first)}|${describe(second)}|${isPreviewing}`;
  if (key !== renderedSubtitles) {
    renderedSubtitles = key;
    renderSubtitles(first, second, isPreviewing);
  }
  highlightCues(isSecondTrack() ? second : first, videoMs);
}

function updateControls(time) {
  if (!stage.classList.contains('is-idle') && time !== lastShownTime) {
    lastShownTime = time;
    seekBar.value = time;
    seekBar.style.setProperty('--progress', `${(time / video.duration) * 100 || 0}%`);
    byId('elapsed').textContent = formatClock(time);
    byId('duration').textContent = ` / ${formatClock(video.duration)}`;
  }
  if (byId('panel').hidden) return;
  updateSyncStatus();
  updateReview();
}

function refresh() {
  const now = performance.now();
  const time = video.currentTime;
  const isControlsUpdateDue = now - lastControlsUpdate >= 100;
  if (time === lastTime && renderedSubtitles !== null && !isControlsUpdateDue) return;
  updateSubtitles(time * 1000 + 0.5);
  if (isControlsUpdateDue) {
    lastControlsUpdate = now;
    updateControls(time);
  }
  lastTime = time;
}

function runAnimationLoop() {
  lastAnimationFrame = performance.now();
  requestAnimationFrame(runAnimationLoop);
  refresh();
}

function warnAboutSilentVideo() {
  const canCheck = 'webkitAudioDecodedByteCount' in video && video.currentTime >= 2 && !video.paused;
  if (audioCheckedFor === video.src || !canCheck) return;
  audioCheckedFor = video.src;
  if (video.webkitAudioDecodedByteCount || !video.videoWidth) return;
  showConversionNotice(
    'No sound was detected. If the video has audio, it is probably AC3, E-AC3 or DTS, which this browser cannot play. This FFmpeg command converts only the audio and copies the video without quality loss. Run it in the video folder:',
    session.videoFile.name,
  );
}

function resumePosition() {
  seekBar.max = video.duration || 1;
  const position = Number(storage.get(positionKey()));
  if (position > 5 && position < video.duration - 20) {
    video.currentTime = position;
    flash(`Resumed at ${formatClock(position)}`);
  }
  byId('resolution').textContent = video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : '';
  if (!video.videoWidth) {
    showNotice('This browser plays the sound but not the picture of this video. Try Microsoft Edge or an H.264 file.');
  }
}

function savePosition() {
  if (!session.videoFile || !video.readyState || Math.abs(video.currentTime - positionSavedAt) <= 1) return;
  positionSavedAt = video.currentTime;
  storage.set(positionKey(), positionSavedAt.toFixed(1));
}

for (const type of ['play', 'pause', 'volumechange']) {
  video.addEventListener(type, () => {
    updateButtons();
    wakeControls();
  });
}
video.addEventListener('volumechange', () => storage.setJson(VOLUME_KEY, { level: video.volume, muted: video.muted }));
video.addEventListener('loadedmetadata', resumePosition);
video.addEventListener('timeupdate', () => {
  savePosition();
  warnAboutSilentVideo();
  refresh();
});
video.addEventListener('seeked', () => {
  pendingFrameTime = null;
  refresh();
});
video.addEventListener('emptied', () => {
  displayedFrameTime = null;
  frameIntervals = [];
  frameDuration = DEFAULT_FRAME_DURATION;
  pendingFrameTime = null;
});
video.addEventListener('error', () => {
  if (!video.src) return;
  showNotice(
    'This browser cannot open this video. Try Microsoft Edge or an H.264 MP4 file. Editing formats such as ProRes do not play in browsers.',
  );
});
if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(trackFrame);
setInterval(() => {
  if (performance.now() - lastAnimationFrame > 120) refresh();
}, 60);
const savedVolume = storage.getJson(VOLUME_KEY);
if (savedVolume?.level >= 0 && savedVolume.level <= 1) {
  video.volume = savedVolume.level;
  video.muted = Boolean(savedVolume.muted);
}
updateButtons();
runAnimationLoop();
