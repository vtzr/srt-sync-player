const TIMING_PATTERN =
  /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;
const FALLBACK_CUE_DURATION = 2000;

function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function toMilliseconds(hours, minutes, seconds, fraction) {
  return (
    ((Number(hours) || 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0'))
  );
}

function dropNextCueNumber(textLines) {
  let last = textLines.length - 1;
  while (last >= 0 && !textLines[last].trim()) last--;
  const isNumber = last >= 0 && /^\s*\d+\s*$/.test(textLines[last]);
  if (isNumber && (last === 0 || !textLines[last - 1].trim())) textLines.length = last;
}

function readTiming(timing) {
  return { start: toMilliseconds(...timing.slice(1, 5)), end: toMilliseconds(...timing.slice(5, 9)) };
}

function finishCues(cues) {
  return cues
    .filter((cue) => cue.raw && toPlainText(cue.raw).trim())
    .map((cue) => ({ ...cue, end: cue.end > cue.start ? cue.end : cue.start + FALLBACK_CUE_DURATION }))
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => ({
      ...cue,
      index,
      isTop: /\{\\an[789]\}/.test(cue.raw),
      shownStart: cue.start,
      shownEnd: cue.end,
      isHidden: false,
      isDoubtful: false,
    }));
}

function parseSrt(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  for (let i = 0; i < lines.length; i++) {
    const timing = TIMING_PATTERN.exec(lines[i]);
    if (!timing) continue;
    const textLines = [];
    while (i + 1 < lines.length && !TIMING_PATTERN.test(lines[i + 1])) textLines.push(lines[++i]);
    if (i + 1 < lines.length) dropNextCueNumber(textLines);
    cues.push({ ...readTiming(timing), raw: textLines.join('\n').trim() });
  }
  return finishCues(cues);
}

const stripOverrides = (raw) => raw.replace(/\{\\[^}]*\}/g, '');
const toPlainText = (raw) =>
  stripOverrides(raw)
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\n/g, ' ');

function appendMarkup(box, raw) {
  let parent = box;
  for (const part of stripOverrides(raw).split(/(<\/?[a-z][^>]*>)/i)) {
    const openTag = /^<([biu])>$/i.exec(part);
    if (openTag) {
      const node = document.createElement(openTag[1]);
      parent.append(node);
      parent = node;
    } else if (/^<\/[biu]>$/i.test(part)) {
      if (parent !== box) parent = parent.parentNode;
    } else if (!/^<\/?[a-z][^>]*>$/i.test(part)) {
      parent.append(part);
    }
  }
}

function renderCues(container, groups) {
  container.replaceChildren();
  for (const { cues, isSecond } of groups) {
    if (!cues.length) continue;
    const line = document.createElement('div');
    const box = document.createElement('span');
    line.className = isSecond ? 'subtitle-line is-second' : 'subtitle-line';
    box.className = 'subtitle-text';
    cues.forEach((cue, position) => {
      if (position) box.append('\n');
      appendMarkup(box, cue.raw);
    });
    line.append(box);
    container.append(line);
  }
}

function formatSrtTime(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds));
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor(total / 60000) % 60;
  const seconds = Math.floor(total / 1000) % 60;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(total % 1000, 3)}`;
}

function serializeSrt(cues) {
  return cues
    .filter((cue) => cue.shownEnd > 0 && !cue.isHidden)
    .map((cue, position) => {
      const timing = `${formatSrtTime(cue.shownStart)} --> ${formatSrtTime(cue.shownEnd)}`;
      return `${position + 1}\r\n${timing}\r\n${cue.raw.replace(/\n/g, '\r\n')}\r\n`;
    })
    .join('\r\n');
}

function hashBytes(bytes) {
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return (hash >>> 0).toString(36) + bytes.length.toString(36);
}
