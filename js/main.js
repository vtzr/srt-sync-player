const VIDEO_EXTENSIONS = /\.(mkv|mp4|mov|webm|m4v|avi|ts|mts)$/i;
const NUDGE_MILLISECONDS = 50;
const LONG_NUDGE_MILLISECONDS = 500;
const CLICK_DELAY = 220;

let subtitleRequest = 0;
let videoUrl = null;
let clickTimer = 0;
let dragDepth = 0;

function showPickedFile(pickerId, fileName) {
  const picker = byId(pickerId);
  picker.classList.add('is-picked');
  picker.querySelector('.picker-name').textContent = fileName;
  picker.querySelector('.button').textContent = 'Change';
  byId('watch').hidden = !session.videoFile;
  byId('watch').textContent = session.cues.length ? 'Watch' : 'Watch without subtitles';
  if (session.videoFile && session.cues.length && !byId('welcome').hidden) enterPlayer();
}

function enterPlayer() {
  byId('welcome').hidden = true;
  byId('player').hidden = false;
  togglePlayback(true);
  wakeControls();
}

function openVideo(file) {
  session.videoFile = file;
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  hideNotice();
  videoUrl = URL.createObjectURL(file);
  video.src = videoUrl;
  byId('video-title').textContent = file.name.replace(/\.[^.]+$/, '');
  byId('resolution').textContent = '';
  restoreAdjustment();
  showPickedFile('pick-video', file.name);
}

async function openSubtitles(file) {
  const request = ++subtitleRequest;
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    showNotice(`"${file.name}" could not be read. Choose the file again.`);
    return;
  }
  if (request !== subtitleRequest) return;
  const cues = parseSrt(decodeText(buffer));
  if (!cues.length) {
    const reassurance = session.cues.length ? ' The current subtitles stay open.' : '';
    showNotice(`No subtitles were found in "${file.name}". Check that it is a valid .srt file.${reassurance}`);
    return;
  }
  const isReplacing = session.cues.length > 0;
  hideNotice();
  Object.assign(session, { cues, subtitleName: file.name, subtitleId: hashBytes(new Uint8Array(buffer)) });
  buildCueList();
  restoreAdjustment();
  showPickedFile('pick-subtitles', file.name);
  byId('no-subtitles').hidden = true;
  byId('sync-tools').hidden = false;
  if (isReplacing && !byId('player').hidden) {
    const hasAdjustment = points.length || baseOffset || audioSync;
    flash(hasAdjustment ? 'Subtitles changed, timing restored' : 'Subtitles changed');
  }
}

async function openFiles(files) {
  for (const file of files) {
    if (/\.srt$/i.test(file.name)) await openSubtitles(file);
    else if (file.type.startsWith('video/') || VIDEO_EXTENSIONS.test(file.name)) openVideo(file);
    else showNotice(`"${file.name}" is not a video or an .srt subtitle file.`);
  }
}

function downloadSubtitles() {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob(['\ufeff' + serializeSrt(session.cues)], { type: 'application/x-subrip' }));
  link.href = url;
  link.download = `${session.subtitleName.replace(/\.srt$/i, '')} - synced.srt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function togglePanel(isOpen = byId('panel').hidden) {
  byId('panel').hidden = !isOpen;
  byId('toggle-panel').setAttribute('aria-expanded', isOpen);
  if (isOpen) revealHighlightedCue();
}

function selectTab(name) {
  for (const tab of ['sync', 'appearance']) {
    byId(`${tab}-tab-panel`).hidden = tab !== name;
    byId(`${tab}-tab`).setAttribute('aria-selected', tab === name);
  }
  shouldFollowCue = name === 'sync';
}

function showSeekTooltip(event) {
  const bounds = seekBar.getBoundingClientRect();
  const x = event.clientX - bounds.left;
  const progress = Math.min(1, Math.max(0, (x - 7) / (bounds.width - 14)));
  byId('seek-tooltip').textContent = formatClock(progress * (video.duration || 0));
  byId('seek-tooltip').style.left = `${Math.min(bounds.width - 28, Math.max(28, x))}px`;
}

const skipLength = (event) => (event.shiftKey ? LONG_SKIP_SECONDS : SKIP_SECONDS);
const nudgeLength = (event) => (event.shiftKey ? LONG_NUDGE_MILLISECONDS : NUDGE_MILLISECONDS);
const isEditing = () => document.activeElement === offsetInput || document.activeElement.matches('[data-setting]');

const SINGLE_SHORTCUTS = {
  ' ': () => togglePlayback(),
  k: () => togglePlayback(),
  f: toggleFullscreen,
  m: toggleMute,
  s: () => togglePanel(),
};
const REPEATABLE_SHORTCUTS = {
  ',': () => stepFrame(-1),
  '<': () => stepFrame(-1),
  ';': () => stepFrame(-1),
  '.': () => stepFrame(1),
  '>': () => stepFrame(1),
  arrowleft: (event) => skipBy(-skipLength(event)),
  arrowright: (event) => skipBy(skipLength(event)),
  arrowup: () => changeVolume(video.volume + 0.05),
  arrowdown: () => changeVolume(video.volume - 0.05),
  g: (event) => nudgeSubtitles(-nudgeLength(event)),
  h: (event) => nudgeSubtitles(nudgeLength(event)),
};

function handleShortcut(event) {
  if (byId('player').hidden || isEditing() || event.ctrlKey || event.altKey || event.metaKey) return;
  const key = event.key.toLowerCase();
  const action = SINGLE_SHORTCUTS[key] ?? REPEATABLE_SHORTCUTS[key];
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  if (SINGLE_SHORTCUTS[key] && event.repeat) return;
  action(event);
  wakeControls();
}

byId('pick-video').onclick = () => byId('video-file').click();
for (const id of ['pick-subtitles', 'add-subtitles', 'change-subtitles']) {
  byId(id).onclick = () => byId('subtitle-file').click();
}
for (const id of ['video-file', 'subtitle-file']) {
  byId(id).onchange = (event) => {
    openFiles([...event.target.files]);
    event.target.value = '';
  };
}
byId('watch').onclick = enterPlayer;

byId('play').onclick = () => togglePlayback();
byId('skip-back').onclick = (event) => skipBy(-skipLength(event));
byId('skip-forward').onclick = (event) => skipBy(skipLength(event));
byId('previous-frame').onclick = () => stepFrame(-1);
byId('next-frame').onclick = () => stepFrame(1);
byId('mute').onclick = toggleMute;
byId('fullscreen').onclick = toggleFullscreen;
byId('toggle-panel').onclick = () => togglePanel();
byId('close-panel').onclick = () => togglePanel(false);
byId('sync-tab').onclick = () => selectTab('sync');
byId('appearance-tab').onclick = () => selectTab('appearance');
volumeBar.oninput = () => {
  video.volume = Number(volumeBar.value);
  video.muted = !video.volume;
};
seekBar.oninput = () => seekTo(Number(seekBar.value));
byId('seek-container').onpointermove = showSeekTooltip;

byId('audio-sync').onclick = syncToAudio;
byId('undo').onclick = undoChange;
byId('reset').onclick = resetAdjustment;
byId('save-subtitles').onclick = downloadSubtitles;
document.querySelectorAll('[data-nudge]').forEach((button) => {
  button.onclick = () => nudgeSubtitles(Number(button.dataset.nudge));
});
offsetInput.onfocus = () => offsetInput.select();
offsetInput.onblur = commitOffsetInput;
offsetInput.onkeydown = (event) => {
  if (event.key === 'Escape') offsetInput.value = '';
  if (event.key === 'Escape' || event.key === 'Enter') offsetInput.blur();
};

video.onclick = (event) => {
  clearTimeout(clickTimer);
  if (event.detail < 2) clickTimer = setTimeout(() => togglePlayback(), CLICK_DELAY);
};
video.ondblclick = () => {
  clearTimeout(clickTimer);
  toggleFullscreen();
};
stage.onpointermove = wakeControls;
stage.onpointerdown = wakeControls;
document.addEventListener('fullscreenchange', () => {
  invalidateSubtitles();
  wakeControls();
  refresh();
});
addEventListener('keydown', handleShortcut, true);
addEventListener(
  'keyup',
  (event) => {
    if (event.key === ' ' && !byId('player').hidden && !isEditing()) event.preventDefault();
  },
  true,
);

addEventListener('dragenter', (event) => {
  event.preventDefault();
  dragDepth++;
  document.body.classList.add('is-dragging');
});
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('is-dragging');
});
addEventListener('dragover', (event) => event.preventDefault());
addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('is-dragging');
  openFiles([...event.dataTransfer.files]);
});
