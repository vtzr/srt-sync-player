let listHoldUntil = 0;
let shouldFollowCue = false;
let highlightedCues = '';

function createCueRow(cue) {
  const row = document.createElement('div');
  row.className = 'cue';
  row.dataset.index = cue.index;
  row.innerHTML = `
    <button class="cue-seek" title="Go to this line"><time></time><span></span></button>
    <button class="button cue-mark" title="This line starts at the current video position">Now</button>
    <button class="cue-remove" title="Remove this sync point" aria-label="Remove this sync point">×</button>`;
  row.querySelector('span').textContent = toPlainText(cue.raw);
  return row;
}

function buildCueList() {
  highlightedCues = '';
  cueList.replaceChildren(...track.cues.map(createCueRow));
  cueList.scrollTop = 0;
}

function updateCueList() {
  const rows = cueList.children;
  if (rows.length !== track.cues.length) return;
  const pinned = new Set(track.points.map((point) => nearestCue(point.fileMs)?.index));
  track.cues.forEach((cue, i) => {
    let note = '';
    if (cue.isHidden) note = ' · outside this video';
    else if (pinned.has(i)) note = ' · sync point';
    else if (cue.isDoubtful) note = ' · may be off';
    rows[i].querySelector('time').textContent = formatClock(cue.shownStart / 1000) + note;
    rows[i].classList.toggle('is-hidden', cue.isHidden);
    rows[i].classList.toggle('is-pinned', pinned.has(i));
    rows[i].classList.toggle('is-doubtful', cue.isDoubtful && !cue.isHidden);
  });
}

function centerHighlightedCue() {
  const row = [...cueList.querySelectorAll('.is-current')].at(-1);
  if (!row) return;
  const rowTop = row.getBoundingClientRect().top - cueList.getBoundingClientRect().top;
  cueList.scrollTop += rowTop - cueList.clientHeight / 2 + row.offsetHeight / 2;
}

function revealHighlightedCue() {
  centerHighlightedCue();
  requestAnimationFrame(centerHighlightedCue);
}

function highlightCues(activeCues, videoMs) {
  const latest = track.cues.findLast((cue) => !cue.isHidden && cue.shownStart <= videoMs);
  const highlighted = activeCues.length ? activeCues : [latest].filter(Boolean);
  const key = `${highlighted.map((cue) => cue.index).join()}|${track.id}`;
  if (key !== highlightedCues) {
    highlightedCues = key;
    cueList.querySelectorAll('.is-current').forEach((row) => row.classList.remove('is-current'));
    highlighted.forEach((cue) => cueList.children[cue.index]?.classList.add('is-current'));
    shouldFollowCue = true;
  }
  const isListVisible = !byId('panel').hidden && !byId('sync-tab-panel').hidden;
  if (shouldFollowCue && isListVisible && performance.now() > listHoldUntil) {
    shouldFollowCue = false;
    revealHighlightedCue();
  }
}

function holdListScroll(milliseconds) {
  listHoldUntil = performance.now() + milliseconds;
  shouldFollowCue = true;
}

cueList.addEventListener('wheel', () => holdListScroll(4000), { passive: true });
cueList.addEventListener('pointerdown', () => holdListScroll(4000));
cueList.addEventListener('pointermove', () => holdListScroll(1500));
cueList.addEventListener('click', (event) => {
  const row = event.target.closest('.cue');
  if (!row) return;
  const cue = track.cues[row.dataset.index];
  if (event.target.closest('.cue-remove')) {
    removePoint(cue);
    flash('Sync point removed');
  } else if (event.target.closest('.cue-mark')) {
    flash(markCue(cue));
  } else if (event.target.closest('.cue-seek')) {
    seekTo(cue.shownStart / 1000);
  }
});
