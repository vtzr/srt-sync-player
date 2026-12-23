const test = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('./load-scripts');

const { parseSubtitles } = loadScripts(['srt.js', 'subtitle-formats.js'], ['parseSubtitles']);

const ASS_HEADER = `[Script Info]
Title: Example

[V4+ Styles]
Format: Name, Fontname, Alignment
Style: Default,Arial,2
Style: Sign,Arial,8

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
const dialogue = (start, end, style, text) => `Dialogue: 0,${start},${end},${style},,0,0,0,,${text}\n`;

test('reads WebVTT without notes, styles or voice tags', () => {
  const cues = parseSubtitles(
    'WEBVTT\n\nNOTE a comment\n\nSTYLE\n::cue { color: red }\n\nintro\n00:01.500 --> 00:03.000 line:5%\n<v Ana>Hi &amp; <i.loud>bye</i></v>\n\n01:00:00.000 --> 01:00:01.000\nLast\n',
  );
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1500);
  assert.equal(cues[0].raw, '{\\an8}Hi & <i>bye</i>');
  assert.equal(cues[0].isTop, true);
  assert.equal(cues[1].start, 3600000);
});

test('reads ASS dialogue with commas, breaks and styles', () => {
  const [cue, sign] = parseSubtitles(
    ASS_HEADER +
      dialogue('0:00:01.20', '0:00:02.00', 'Default', '{\\i1}Yes{\\i0}, go\\Nnow') +
      dialogue('0:00:03.00', '0:00:04.00', 'Sign', 'Harbor'),
  );
  assert.equal(cue.start, 1200);
  assert.equal(cue.raw, '<i>Yes</i>, go\nnow');
  assert.equal(cue.isTop, false);
  assert.equal(sign.isTop, true);
});

test('drops ASS drawings and merges frame by frame repeats', () => {
  const cues = parseSubtitles(
    ASS_HEADER +
      dialogue('0:00:01.00', '0:00:02.00', 'Default', '{\\p1}m 0 0 l 9 9{\\p0}') +
      dialogue('0:00:03.00', '0:00:03.04', 'Sign', '{\\pos(1,1)}Moving') +
      dialogue('0:00:03.04', '0:00:03.08', 'Sign', '{\\pos(2,2)}Moving'),
  );
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 3000);
  assert.equal(cues[0].end, 3080);
});

test('falls back to SRT', () => {
  assert.equal(parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nHello\n').length, 1);
  assert.equal(parseSubtitles('not a subtitle').length, 0);
});
