const test = require('node:test');
const assert = require('node:assert/strict');
const { loadScripts } = require('./load-scripts');

const { readAc3Header, readAc3BandEnergy, readEac3Header, readEac3BandEnergy, isEac3 } = loadScripts(
  ['audio-features.js', 'ac3.js', 'eac3.js'],
  ['readAc3Header', 'readAc3BandEnergy', 'readEac3Header', 'readEac3BandEnergy', 'isEac3'],
);

const AC3_TONE = Buffer.from(
  'C3cPEAhAL4QpQ/cANE8fy5dcvXap8/fPnojq+fPq6URxfPnz54dwvnz589N4zL/AEPoGGhu/mAOw0S4rkdRRTDnPorvh7gcL8xr/TRFWo7vDtQADA/XYgCD7mOkbyRzqtaAC6GpVyvc9M7mmv566nmO8SE0AA/fwDABIALRFtwtUQPoTxUf07lUax8DTfsJo6KWTvEwlAPoGGhu/mAOw0S4rkdRRTDnPorvh7gcL8xr/TRFWo7vDtQADA/XYgCD7mOkbyRzqtaAC6GpVyvc9M7mmv566nmO8SE0AA/fwDABIALRFtwtUQPoTxUf07lUax8DTfsJo6KWTvEwkAACfHw==',
  'base64',
);
const EAC3_TONE = Buffer.from(
  'C3cAfzKHwAAAB5gh+4AaJ4/ly65eu1T5++fPRHV8+fV0oji+fPnzw7hfPnz56bxj6DGjd/MB2aJcVyOoophzn0V3w9wOF+Ya36SIg9Wu8IdUAYXvYgCPubpG8kc6rWgAuhqVcr3PTO5o1/rrXTTx4jIBgD88BgAkAWotuFqiB9CeKj+ncqjWPgabeoS5y5alvEdeEfQY0bv5gOzRLiuR1FFMOc+iu+HuBwvzDW/SREHq13hDqgDC97EAR9zdI3kjnVa0AF0NSrle56Z3NGv9da6aePEZAMAfngMAEgC1FtwtUQPoTxUf07lUax8DTb1CXOXLUt4jrwgAAAAAAABPTg==',
  'base64',
);
const TONE_BAND = 2;

const loudestBand = (energy) => energy.indexOf(Math.max(...energy));

test('reads a 1 kHz tone from an AC-3 frame', () => {
  const energy = new Float32Array(8);
  assert.equal(isEac3(AC3_TONE, 0), false);
  assert.equal(readAc3Header(AC3_TONE, 0).size, AC3_TONE.length);
  assert.equal(readAc3BandEnergy(AC3_TONE, energy), true);
  assert.equal(loudestBand(energy), TONE_BAND);
});

test('reads a 1 kHz tone from an E-AC-3 frame', () => {
  const energy = new Float32Array(8);
  const header = readEac3Header(EAC3_TONE, 0);
  assert.equal(isEac3(EAC3_TONE, 0), true);
  assert.equal(header.size, EAC3_TONE.length);
  assert.equal(header.duration, 0.032);
  assert.equal(readEac3BandEnergy(EAC3_TONE, header, energy), true);
  assert.equal(loudestBand(energy), TONE_BAND);
});

test('rejects data that is not a Dolby frame', () => {
  assert.equal(readEac3Header(Buffer.alloc(64), 0), null);
  assert.equal(readAc3Header(Buffer.alloc(64), 0), null);
});
