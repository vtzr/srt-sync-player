const VIDEO_EXTENSIONS = /\.(mkv|mp4|mov|webm|m4v|avi|ts|mts)$/i;
const NUDGE_MILLISECONDS = 50;
const LONG_NUDGE_MILLISECONDS = 500;
const CLICK_DELAY = 220;

const subtitleRequests = [0, 0];
let pickedTrackIndex = 0;
let videoUrl = null;
let clickTimer = 0;
let dragDepth = 0;
let wasIdleOnPress = false;

function showPickedFile(pickerId, fileName) {
  const picker = byId(pickerId);
  picker.classList.add('is-picked');
  picker.querySelector('.picker-name').textContent = fileName;
  picker.querySelector('.button').textContent = 'Change';
  byId('watch').hidden = !session.videoFile;
  byId('watch').textContent = session.tracks[0].cues.length ? 'Watch' : 'Watch without subtitles';
  if (session.videoFile && session.tracks[0].cues.length && !byId('welcome').hidden) enterPlayer();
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
  restoreAdjustments();
  showPickedFile('pick-video', file.name);
}

function updateTrackSwitch() {
  const [first, second] = session.tracks;
  const hasSecond = second.cues.length > 0;
  byId('first-track').textContent = first.name;
  byId('first-track').title = first.name;
  byId('second-track').textContent = hasSecond ? second.name : '+ Second subtitles';
  byId('second-track').title = hasSecond ? second.name : 'Show another subtitle file at the same time';
  byId('first-track').setAttribute('aria-pressed', !isSecondTrack());
  byId('second-track').setAttribute('aria-pressed', isSecondTrack());
  byId('remove-second').hidden = !hasSecond;
}

function selectTrack(index) {
  if (track !== session.tracks[index]) stopAnalysis();
  track = session.tracks[index];
  reviewedCue = null;
  buildCueList();
  updateTimeline();
  updateTrackSwitch();
}

function removeSecondTrack() {
  resetTrack(1);
  selectTrack(0);
  flash('Second subtitles removed');
}

async function openSubtitles(file, index = session.tracks.indexOf(track)) {
  const request = ++subtitleRequests[index];
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    showNotice(`"${file.name}" could not be read. Choose the file again.`);
    return;
  }
  if (request !== subtitleRequests[index]) return;
  const cues = parseSubtitles(decodeText(buffer));
  const target = session.tracks[index];
  if (!cues.length) {
    const reassurance = target.cues.length ? ' The current subtitles stay open.' : '';
    showNotice(`No subtitles were found in "${file.name}". Check that it is a valid subtitle file.${reassurance}`);
    return;
  }
  const id = hashBytes(new Uint8Array(buffer));
  if (session.tracks[1 - index].id === id) {
    showNotice(`"${file.name}" is already open as the ${index ? 'first' : 'second'} subtitles.`);
    return;
  }
  const isReplacing = target.cues.length > 0;
  hideNotice();
  stopAnalysis();
  Object.assign(target, { cues, id, name: file.name });
  track = target;
  loadAdjustment();
  byId('no-subtitles').hidden = true;
  byId('sync-tools').hidden = false;
  selectTrack(index);
  if (index === 0) showPickedFile('pick-subtitles', file.name);
  if (byId('player').hidden) return;
  const hasAdjustment = track.points.length || track.baseOffset || track.audioSync;
  const subject = index ? 'Second subtitles' : 'Subtitles';
  const action = isReplacing ? 'changed' : 'added';
  flash(hasAdjustment ? `${subject} ${action}, timing restored` : `${subject} ${action}`);
}

async function openFiles(files, trackIndex) {
  const subtitleFiles = files.filter((file) => SUBTITLE_EXTENSIONS.test(file.name));
  const videoFiles = files.filter(
    (file) => !subtitleFiles.includes(file) && (file.type.startsWith('video/') || VIDEO_EXTENSIONS.test(file.name)),
  );
  const unknown = files.find((file) => !subtitleFiles.includes(file) && !videoFiles.includes(file));
  if (videoFiles.length) openVideo(videoFiles[0]);
  if (subtitleFiles.length === 1) await openSubtitles(subtitleFiles[0], trackIndex);
  if (subtitleFiles.length > 1) {
    await openSubtitles(subtitleFiles[1], 1);
    await openSubtitles(subtitleFiles[0], 0);
  }
  if (subtitleFiles.length > 2) showNotice('Only two subtitle files can be open at once. The first two were opened.');
  else if (unknown) showNotice(`"${unknown.name}" is not a video or a subtitle file (.srt, .vtt, .ass or .ssa).`);
}

function pickSubtitles(index) {
  pickedTrackIndex = index;
  byId('subtitle-file').click();
}

function downloadSubtitles() {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob(['\ufeff' + serializeSrt(track.cues)], { type: 'application/x-subrip' }));
  link.href = url;
  link.download = `${track.name.replace(SUBTITLE_EXTENSIONS, '')} - synced.srt`;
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
  n: markNearestCue,
  y: confirmPassage,
  '?': () => toggleHelp(),
};
const REPEATABLE_SHORTCUTS = {
  ',': () => stepFrame(-1),
  '<': () => stepFrame(-1),
  ';': () => stepFrame(-1),
  '.': () => stepFrame(1),
  '>': () => stepFrame(1),
  c: (event) => goToPassage(event.shiftKey ? -1 : 1),
  arrowleft: (event) => skipBy(-skipLength(event)),
  arrowright: (event) => skipBy(skipLength(event)),
  arrowup: () => changeVolume(video.volume + 0.05),
  arrowdown: () => changeVolume(video.volume - 0.05),
  g: (event) => nudgeSubtitles(-nudgeLength(event)),
  h: (event) => nudgeSubtitles(nudgeLength(event)),
};

function toggleHelp() {
  const help = byId('help');
  if (help.open) help.close();
  else help.showModal();
}

function handleEscape(event) {
  if (!byId('notice').hidden) hideNotice();
  else if (!byId('panel').hidden) togglePanel(false);
  else return;
  event.preventDefault();
}

function handleShortcut(event) {
  if (byId('player').hidden || isEditing() || byId('help').open) return;
  const key = event.key.toLowerCase();
  if (key === 'escape') {
    handleEscape(event);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey) {
    event.preventDefault();
    flash(track.undoStack.length ? 'Undone' : 'Nothing to undo');
    undoChange();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const action = SINGLE_SHORTCUTS[key] ?? REPEATABLE_SHORTCUTS[key];
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  if (SINGLE_SHORTCUTS[key] && event.repeat) return;
  action(event);
  wakeControls();
}

byId('pick-video').onclick = () => byId('video-file').click();
byId('pick-subtitles').onclick = () => pickSubtitles(0);
for (const id of ['add-subtitles', 'change-subtitles']) {
  byId(id).onclick = () => pickSubtitles(session.tracks.indexOf(track));
}
byId('first-track').onclick = () => selectTrack(0);
byId('second-track').onclick = () => (session.tracks[1].cues.length ? selectTrack(1) : pickSubtitles(1));
byId('remove-second').onclick = removeSecondTrack;
byId('video-file').onchange = (event) => {
  openFiles([...event.target.files]);
  event.target.value = '';
};
byId('subtitle-file').onchange = (event) => {
  openFiles([...event.target.files], pickedTrackIndex);
  event.target.value = '';
};
byId('watch').onclick = enterPlayer;

byId('play').onclick = () => togglePlayback();
byId('skip-back').onclick = (event) => skipBy(-skipLength(event));
byId('skip-forward').onclick = (event) => skipBy(skipLength(event));
byId('previous-frame').onclick = () => stepFrame(-1);
byId('next-frame').onclick = () => stepFrame(1);
byId('mute').onclick = toggleMute;
byId('fullscreen').onclick = toggleFullscreen;
byId('open-help').onclick = toggleHelp;
byId('close-help').onclick = toggleHelp;
byId('help').onclick = (event) => {
  if (event.target === byId('help')) toggleHelp();
};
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
  if (event.pointerType === 'touch' && wasIdleOnPress) return;
  if (event.detail < 2) clickTimer = setTimeout(() => togglePlayback(), CLICK_DELAY);
};
video.ondblclick = () => {
  clearTimeout(clickTimer);
  toggleFullscreen();
};
stage.onpointermove = wakeControls;
stage.onpointerdown = () => {
  wasIdleOnPress = stage.classList.contains('is-idle');
  wakeControls();
};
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
