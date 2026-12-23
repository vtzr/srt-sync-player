const byId = (id) => document.getElementById(id);

const video = byId('video');
const stage = byId('stage');
const cueList = byId('cue-list');
const offsetInput = byId('offset-input');

function formatClock(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const total = Math.floor(Math.abs(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const paddedSeconds = String(total % 60).padStart(2, '0');
  const prefix = hours ? `${hours}:${String(minutes).padStart(2, '0')}` : minutes;
  return `${seconds < 0 ? '−' : ''}${prefix}:${paddedSeconds}`;
}

function formatSeconds(milliseconds) {
  return (milliseconds / 1000).toFixed(milliseconds % 10 ? 3 : 2).replace('-', '−');
}

function flash(message) {
  const element = byId('flash');
  element.textContent = message;
  element.classList.remove('is-visible');
  void element.offsetWidth;
  element.classList.add('is-visible');
}

function showNotice(message, command = '') {
  byId('notice-message').textContent = message;
  byId('notice-command').textContent = command;
  byId('notice-command').hidden = !command;
  byId('notice-copy').hidden = !command;
  byId('notice-copy').textContent = 'Copy command';
  byId('notice').hidden = false;
}

function hideNotice() {
  byId('notice').hidden = true;
}

function showConversionNotice(message, fileName) {
  const quote = (text) => `'${text.replace(/'/g, "''")}'`;
  const output = `${fileName.replace(/\.[^.]+$/, '')} - player.mp4`;
  showNotice(
    message,
    `ffmpeg -i ${quote(fileName)} -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -b:a 320k ${quote(output)}`,
  );
}

byId('notice-close').onclick = hideNotice;
byId('notice-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(byId('notice-command').textContent);
    byId('notice-copy').textContent = 'Copied';
  } catch {
    byId('notice-copy').textContent = 'Select and copy';
  }
};
