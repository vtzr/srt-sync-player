const SUBTITLE_EXTENSIONS = /\.(srt|vtt|ass|ssa)$/i;
const TOP_TAG = '{\\an8}';
const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '', rlm: '' };
const FRAME_GAP = 60;

const decodeEntities = (text) => text.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => HTML_ENTITIES[name]);

function parseVtt(text) {
  const cues = [];
  for (const block of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = block.replace(/^\n+/, '').split('\n');
    const timingIndex = lines.findIndex((line) => TIMING_PATTERN.test(line));
    if (timingIndex < 0 || timingIndex > 1) continue;
    const timing = TIMING_PATTERN.exec(lines[timingIndex]);
    const linePosition = /\bline:(-?\d+)(%?)/.exec(lines[timingIndex]);
    const isTop = linePosition && Number(linePosition[1]) >= 0 && Number(linePosition[1]) < (linePosition[2] ? 50 : 8);
    const content = lines
      .slice(timingIndex + 1)
      .join('\n')
      .replace(/<([biu])[.\s][^>]*>/gi, '<$1>')
      .replace(/<(?!\/?[biu]>)[^>]*>/gi, '');
    cues.push({ ...readTiming(timing), raw: (isTop ? TOP_TAG : '') + decodeEntities(content).trim() });
  }
  return finishCues(cues);
}

function readAssTime(value) {
  const match = /^\s*(\d+):(\d{1,2}):(\d{1,2})[.:](\d{1,3})\s*$/.exec(value ?? '');
  return match ? toMilliseconds(...match.slice(1)) : NaN;
}

function convertAssText(text, isTop) {
  let isDrawing = false;
  const content = text
    .split(/(\{[^}]*\})/)
    .map((part) => {
      if (!part.startsWith('{')) return isDrawing ? '' : part;
      const drawing = /\\p(\d+)/.exec(part);
      if (drawing) isDrawing = drawing[1] !== '0';
      return [...part.matchAll(/\\([biu])(\d+)/g)]
        .map(([, tag, value]) => (value === '0' ? `</${tag}>` : `<${tag}>`))
        .join('');
    })
    .join('')
    .replace(/\\N/g, '\n')
    .replace(/\\n|\\h/g, ' ')
    .replace(/<([biu])>\s*<\/\1>/g, '')
    .trim();
  return content && (isTop || /\\an[789]/.test(text) ? TOP_TAG : '') + content;
}

function mergeRepeatedCues(cues) {
  const latest = new Map();
  const merged = [];
  for (const cue of cues.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = latest.get(cue.raw);
    if (previous && cue.start <= previous.end + FRAME_GAP) {
      previous.end = Math.max(previous.end, cue.end);
      continue;
    }
    latest.set(cue.raw, cue);
    merged.push(cue);
  }
  return merged;
}

function parseAss(text) {
  const topStyles = new Set();
  const cues = [];
  let section = '';
  let columns = [];
  for (const line of text.split(/\r\n?|\n/)) {
    const heading = /^\s*\[(.+)\]\s*$/.exec(line);
    if (heading) {
      section = heading[1].toLowerCase();
      columns = [];
      continue;
    }
    const entry = /^\s*(Format|Style|Dialogue)\s*:\s*(.*)$/i.exec(line);
    if (!entry) continue;
    const kind = entry[1].toLowerCase();
    if (kind === 'format') {
      columns = entry[2].split(',').map((name) => name.trim().toLowerCase());
      continue;
    }
    const values = entry[2].split(',');
    const valueOf = (name) => values[columns.indexOf(name)]?.trim();
    if (kind === 'style') {
      const alignment = Number(valueOf('alignment'));
      const isTop = section.includes('+') ? alignment >= 7 : alignment >= 5 && alignment <= 7;
      if (isTop) topStyles.add(valueOf('name'));
      continue;
    }
    if (section !== 'events' || !columns.includes('text')) continue;
    const start = readAssTime(valueOf('start'));
    const end = readAssTime(valueOf('end'));
    const content = values.slice(columns.indexOf('text')).join(',');
    const raw = convertAssText(content, topStyles.has(valueOf('style')));
    if (Number.isFinite(start) && Number.isFinite(end)) cues.push({ start, end, raw });
  }
  return finishCues(mergeRepeatedCues(cues.filter((cue) => cue.raw)));
}

function parseSubtitles(text) {
  const content = text.replace(/^\ufeff/, '');
  if (/^\s*WEBVTT/.test(content)) return parseVtt(content);
  if (/^\s*\[(Script Info|Events)\]/im.test(content)) return parseAss(content);
  return parseSrt(content);
}
