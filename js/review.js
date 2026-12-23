const REVIEW_LEAD_SECONDS = 2;
const REVIEW_EXIT_SECONDS = 15;
const PASSAGE_GAP = 2;
const MAX_MARK_DISTANCE = 20000;

let reviewedCue = null;

function findPassages() {
  const passages = [];
  for (const cue of track.cues) {
    if (!cue.isDoubtful || cue.isHidden) continue;
    const last = passages.at(-1);
    if (last && cue.index - last.at(-1).index <= PASSAGE_GAP) last.push(cue);
    else passages.push([cue]);
  }
  return passages;
}

function findReviewedPassage(passages = findPassages()) {
  if (!reviewedCue) return null;
  const now = video.currentTime;
  const passage = passages.find((cues) => cues.includes(reviewedCue));
  if (!passage) return null;
  const isNearby =
    now > passage[0].shownStart / 1000 - REVIEW_EXIT_SECONDS &&
    now < passage.at(-1).shownEnd / 1000 + REVIEW_EXIT_SECONDS;
  return isNearby ? passage : null;
}

function updateReview() {
  const passages = findPassages();
  const current = findReviewedPassage(passages);
  byId('review').hidden = !passages.length;
  const total = passages.length === 1 ? '1 passage' : `${passages.length} passages`;
  const text = current ? `Passage ${passages.indexOf(current) + 1} of ${passages.length}` : `${total} may be off`;
  if (byId('review-status').textContent !== text) byId('review-status').textContent = text;
  byId('review-confirm').hidden = !current;
  byId('review-next').textContent = current ? 'Next' : 'Check';
}

function goToPassage(direction) {
  const passages = findPassages();
  if (!passages.length) {
    flash(track.audioSync ? 'Nothing left to check' : 'Sync to audio first');
    return;
  }
  const current = findReviewedPassage(passages);
  const now = video.currentTime * 1000;
  let target;
  if (current) target = passages[passages.indexOf(current) + direction];
  else if (direction > 0) target = passages.find((cues) => cues[0].shownStart > now);
  else target = passages.findLast((cues) => cues[0].shownStart < now);
  target ??= direction > 0 ? passages[0] : passages.at(-1);
  reviewedCue = target[0];
  seekTo(reviewedCue.shownStart / 1000 - REVIEW_LEAD_SECONDS);
  togglePlayback(true);
  updateReview();
  flash(`Passage ${passages.indexOf(target) + 1} of ${passages.length}`);
}

function confirmPassage() {
  const passage = findReviewedPassage();
  if (!passage) return;
  const indexes = passage.map((cue) => cue.index);
  applyChange(() => {
    track.audioSync = { ...track.audioSync, confirmed: [...(track.audioSync.confirmed ?? []), ...indexes] };
  });
  if (findPassages().length) goToPassage(1);
  else flash('Everything checked');
}

function markNearestCue() {
  if (!track.cues.length) {
    flash('No subtitles loaded');
    return;
  }
  const now = video.currentTime * 1000;
  const distance = (cue) => Math.abs(cue.shownStart - now);
  const cue = findReviewedPassage()
    ? reviewedCue
    : track.cues
        .filter((item) => !item.isHidden)
        .reduce((best, item) => (distance(item) < distance(best) ? item : best));
  if (distance(cue) > MAX_MARK_DISTANCE) {
    flash('No line near this point');
    return;
  }
  const text = toPlainText(cue.raw);
  markCue(cue);
  flash(`Starts now: ${text.length > 42 ? `${text.slice(0, 40)}…` : text}`);
}

byId('review-next').onclick = () => goToPassage(1);
byId('review-confirm').onclick = confirmPassage;
