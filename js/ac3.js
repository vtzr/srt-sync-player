const AC3_BITRATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const AC3_SAMPLE_RATES = [48000, 44100, 32000];
const AC3_CHANNEL_COUNTS = [2, 1, 2, 3, 3, 4, 4, 5];
const AC3_SAMPLES_PER_FRAME = 1536;

const isAc3Sync = (bytes, position) => bytes[position] === 0x0b && bytes[position + 1] === 0x77;

function readAc3Header(bytes, position) {
  if (!isAc3Sync(bytes, position)) return null;
  const sampleRateCode = bytes[position + 4] >> 6;
  const sizeCode = bytes[position + 4] & 63;
  const bitrate = AC3_BITRATES[sizeCode >> 1];
  const sampleRate = AC3_SAMPLE_RATES[sampleRateCode];
  if (!sampleRate || !bitrate) return null;
  let size = bitrate * 4;
  if (sampleRate === 32000) size = bitrate * 6;
  if (sampleRate === 44100)
    size = 2 * (Math.floor((bitrate * 1000 * AC3_SAMPLES_PER_FRAME) / 44100 / 16) + (sizeCode & 1));
  return { size, duration: AC3_SAMPLES_PER_FRAME / sampleRate };
}

function createBitReader(bytes, startBit) {
  let position = startBit;
  return (count) => {
    let value = 0;
    for (let i = 0; i < count; i++) {
      value = value * 2 + ((bytes[position >> 3] >> (7 - (position & 7))) & 1);
      position++;
    }
    return value;
  };
}

function addExponentGroups(read, spectrum, groupCount, step, firstBin, firstExponent) {
  let bin = firstBin;
  let exponent = firstExponent;
  for (let group = 0; group < groupCount; group++) {
    const packed = read(7);
    if (packed > 124) return false;
    const deltas = [Math.floor(packed / 25) - 2, Math.floor((packed % 25) / 5) - 2, (packed % 5) - 2];
    for (const delta of deltas) {
      exponent += delta;
      if (exponent < 0 || exponent > 24) return false;
      for (let i = 0; i < step && bin < 256; i++) spectrum[bin++] += 2 ** (-2 * exponent);
    }
  }
  return true;
}

function readAc3BandEnergy(bytes, output) {
  if (!isAc3Sync(bytes, 0)) return false;
  const read = createBitReader(bytes, 40);
  if (read(5) > 8) return false;
  read(3);
  const channelMode = read(3);
  if (channelMode & 1 && channelMode !== 1) read(2);
  if (channelMode & 4) read(2);
  if (channelMode === 2) read(2);
  const hasLowFrequency = read(1);
  const channelCount = AC3_CHANNEL_COUNTS[channelMode];

  for (let program = 0; program < (channelMode ? 1 : 2); program++) {
    read(5);
    if (read(1)) read(8);
    if (read(1)) read(8);
    if (read(1)) read(7);
  }
  read(2);
  if (read(1)) read(14);
  if (read(1)) read(14);
  if (read(1)) {
    const extraBytes = read(6) + 1;
    for (let i = 0; i < extraBytes; i++) read(8);
  }

  read(channelCount);
  read(channelCount);
  if (read(1)) read(8);
  if (!channelMode && read(1)) read(8);

  let isCoupled = 0;
  let hasPhaseFlags = 0;
  let couplingStart = 0;
  let couplingEnd = 0;
  let couplingBands = 0;
  const channelIsCoupled = [];
  if (read(1)) isCoupled = read(1);
  if (isCoupled) {
    for (let channel = 0; channel < channelCount; channel++) channelIsCoupled[channel] = read(1);
    if (channelMode === 2) hasPhaseFlags = read(1);
    couplingStart = read(4);
    couplingEnd = read(4);
    const subBands = 3 + couplingEnd - couplingStart;
    couplingBands = subBands;
    for (let i = 1; i < subBands; i++) couplingBands -= read(1);

    let hasCoordinates = false;
    for (let channel = 0; channel < channelCount; channel++) {
      if (!channelIsCoupled[channel] || !read(1)) continue;
      hasCoordinates = true;
      read(2);
      for (let band = 0; band < couplingBands; band++) read(8);
    }
    if (hasPhaseFlags && hasCoordinates) read(couplingBands);
  }

  if (channelMode === 2 && read(1)) {
    if (!isCoupled || couplingStart > 2) read(4);
    else read(couplingStart ? 3 : 2);
  }

  const couplingStrategy = isCoupled ? read(2) : 0;
  const strategies = [];
  for (let channel = 0; channel < channelCount; channel++) strategies[channel] = read(2);
  if (hasLowFrequency) read(1);
  const bandwidths = [];
  for (let channel = 0; channel < channelCount; channel++) {
    if (strategies[channel] && !channelIsCoupled[channel]) bandwidths[channel] = read(6);
  }

  const spectrum = new Float64Array(256);
  const firstCoupledBin = 37 + 12 * couplingStart;
  if (couplingStrategy) {
    const exponent = read(4) * 2;
    const step = 1 << (couplingStrategy - 1);
    const groups = ((couplingEnd + 3 - couplingStart) * 12) / (3 * step);
    if (!addExponentGroups(read, spectrum, groups, step, firstCoupledBin, exponent)) return false;
  }
  for (let channel = 0; channel < channelCount; channel++) {
    if (!strategies[channel]) return false;
    const endBin = channelIsCoupled[channel] ? firstCoupledBin : 37 + 3 * (bandwidths[channel] + 12);
    const step = 1 << (strategies[channel] - 1);
    const groups = Math.floor((endBin - 1 + 3 * (step - 1)) / (3 * step));
    if (!addExponentGroups(read, spectrum, groups, step, 1, read(4))) return false;
    read(2);
  }
  writeBandEnergy(spectrum, output);
  return true;
}
