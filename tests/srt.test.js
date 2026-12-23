const test = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('./load-scripts');

const { decodeText, parseSrt, serializeSrt, toPlainText, formatSrtTime, hashBytes } = loadScripts(
  ['srt.js'],
  ['decodeText', 'parseSrt', 'serializeSrt', 'toPlainText', 'formatSrtTime', 'hashBytes'],
);

const SAMPLE =
  '1\n00:00:01,000 --> 00:00:03,500\nFirst line\nSecond line\n\n2\n00:00:05,250 --> 00:00:06,000\n<i>Third</i>\n';

test('parses timing and multiline text', () => {
  const cues = parseSrt(SAMPLE);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1000);
  assert.equal(cues[0].end, 3500);
  assert.equal(cues[0].raw, 'First line\nSecond line');
  assert.equal(toPlainText(cues[1].raw), 'Third');
});

test('sorts cues and repairs invalid end times', () => {
  const cues = parseSrt('00:00:09,000 --> 00:00:08,000\nLater\n\n00:00:02,000 --> 00:00:03,000\nSooner\n');
  assert.equal(cues[0].raw, 'Sooner');
  assert.equal(cues[1].end, 11000);
});

test('keeps numeric dialogue that is not a cue number', () => {
  const [cue] = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nCount:\n42\n');
  assert.equal(cue.raw, 'Count:\n42');
});

test('detects top positioned cues', () => {
  const [cue] = parseSrt('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Sign\n');
  assert.equal(cue.isTop, true);
  assert.equal(toPlainText(cue.raw), 'Sign');
});

test('round trips through the exported file', () => {
  const cues = parseSrt(SAMPLE);
  const restored = parseSrt(serializeSrt(cues));
  assert.deepEqual(
    [...restored].map(({ start, end, raw }) => [start, end, raw]),
    [...cues].map(({ start, end, raw }) => [start, end, raw]),
  );
});

test('decodes UTF-8 and falls back to Windows-1252', () => {
  assert.equal(decodeText(Buffer.from('café', 'utf8')), 'café');
  assert.equal(decodeText(Buffer.from('café', 'latin1')), 'café');
});

test('formats times and distinguishes file contents', () => {
  assert.equal(formatSrtTime(3723004), '01:02:03,004');
  assert.notEqual(hashBytes(Buffer.from('a')), hashBytes(Buffer.from('b')));
});
