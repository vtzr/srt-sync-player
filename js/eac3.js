const EAC3_BLOCK_COUNTS = [1, 2, 3, 6];
const DEFAULT_COUPLING_BANDS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 1, 1, 1, 1];
const DEFAULT_EXTENSION_BANDS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1];
const SAMPLES_PER_BLOCK = 256;
const DEPENDENT_STREAM = 1;
const CONVERTED_STREAM = 2;
const RESERVED_STREAM = 3;

const isEac3 = (bytes, position) => bytes[position + 5] >> 3 > 10 && bytes[position + 5] >> 3 <= 16;

function readEac3Header(bytes, position) {
  if (!isAc3Sync(bytes, position)) return null;
  const streamType = bytes[position + 2] >> 6;
  const substream = (bytes[position + 2] >> 3) & 7;
  const size = 2 * ((((bytes[position + 2] & 7) << 8) | bytes[position + 3]) + 1);
  const rateCode = bytes[position + 4] >> 6;
  const secondCode = (bytes[position + 4] >> 4) & 3;
  const isReduced = rateCode === 3;
  const sampleRate = isReduced ? AC3_SAMPLE_RATES[secondCode] / 2 : AC3_SAMPLE_RATES[rateCode];
  if (!sampleRate || streamType === RESERVED_STREAM) return null;
  const blockCount = isReduced ? 6 : EAC3_BLOCK_COUNTS[secondCode];
  const isMain = streamType !== DEPENDENT_STREAM && substream === 0;
  return { size, blockCount, isMain, duration: isMain ? (blockCount * SAMPLES_PER_BLOCK) / sampleRate : 0 };
}

function skipMixingMetadata(read, { channelMode, hasLowFrequency, streamType, blockCount, programCount }) {
  if (channelMode > 2) {
    read(2);
    if (channelMode & 1) read(6);
    if (channelMode & 4) read(6);
  }
  if (hasLowFrequency && read(1)) read(5);
  if (streamType !== 0) return;
  for (let program = 0; program <= programCount; program++) if (read(1)) read(6);
  const parameterKind = read(2);
  if (parameterKind === 1) read(5);
  if (parameterKind === 2) read(12);
  if (parameterKind === 3) read((read(5) + 2) * 8);
  if (channelMode < 2) {
    for (let program = 0; program < programCount; program++) if (read(1)) read(14);
  }
  if (read(1)) {
    for (let block = 0; block < blockCount; block++) if (blockCount === 1 || read(1)) read(5);
  }
}

function skipInformation(read, { channelMode, programCount, isReduced }) {
  read(5);
  if (channelMode === 2) read(4);
  if (channelMode >= 6) read(2);
  for (let program = 0; program < programCount; program++) if (read(1)) read(8);
  if (!isReduced) read(1);
}

function readStreamInformation(read, blockCount) {
  const streamType = read(2);
  read(14);
  const isReduced = read(2) === 3;
  read(2);
  const channelMode = read(3);
  const hasLowFrequency = read(1);
  read(5);
  const programCount = channelMode ? 1 : 2;
  const stream = { streamType, blockCount, isReduced, channelMode, hasLowFrequency, programCount };
  for (let program = 0; program < programCount; program++) {
    read(5);
    if (read(1)) read(8);
  }
  if (streamType === DEPENDENT_STREAM && read(1)) read(16);
  if (read(1)) skipMixingMetadata(read, stream);
  if (read(1)) skipInformation(read, stream);
  if (streamType === 0 && blockCount !== 6) read(1);
  if (streamType === CONVERTED_STREAM && (blockCount === 6 || read(1))) read(6);
  if (read(1)) read((read(6) + 1) * 8);
  return stream;
}

function decodeFrameStrategy(code) {
  let run = 1;
  while (run < 6 && !(code & (32 >> run))) run++;
  let first = 3;
  if (run > 1) first = 2;
  if (run > 3) first = 1;
  return { first, isReused: code === 0 };
}

function readExponentStrategies(read, { blockCount, channelCount, couplingUse, usesBlockSyntax }) {
  const strategies = Array.from({ length: channelCount + 1 }, () => ({ first: 0, isReused: true }));
  if (!usesBlockSyntax) {
    const firstChannel = couplingUse.some(Boolean) ? 0 : 1;
    for (let channel = firstChannel; channel <= channelCount; channel++) {
      strategies[channel] = decodeFrameStrategy(read(5));
    }
    return strategies;
  }
  for (let block = 0; block < blockCount; block++) {
    for (let channel = couplingUse[block] ? 0 : 1; channel <= channelCount; channel++) {
      const strategy = read(2);
      if (block === 0) strategies[channel].first = strategy;
      else if (strategy) strategies[channel].isReused = false;
    }
  }
  return strategies;
}

function readFrameInformation(read, stream, channelCount, frameSize) {
  const { blockCount, channelMode, hasLowFrequency, streamType } = stream;
  const usesBlockSyntax = blockCount === 6 ? read(1) : 1;
  const mayUseTransform = blockCount === 6 ? read(1) : 0;
  const noiseStrategy = read(2);
  const hasTransients = read(1);
  const hasBlockSwitch = read(1);
  const hasDither = read(1);
  read(4);
  const hasAttenuation = read(1);

  const couplingUse = Array(blockCount).fill(0);
  let isCouplingStable = true;
  if (channelMode > 1) {
    for (let block = 0; block < blockCount; block++) {
      const isUpdated = block === 0 || read(1);
      couplingUse[block] = isUpdated ? read(1) : couplingUse[block - 1];
      if (block && isUpdated) isCouplingStable = false;
    }
  }
  const strategies = readExponentStrategies(read, { blockCount, channelCount, couplingUse, usesBlockSyntax });
  let isLowFrequencyReused = true;
  if (hasLowFrequency) {
    for (let block = 0; block < blockCount; block++) if (read(1) && block) isLowFrequencyReused = false;
  }
  if (streamType === 0 && (blockCount === 6 || read(1))) read(5 * channelCount);
  if (mayUseTransform) {
    if (couplingUse.every(Boolean) && isCouplingStable && strategies[0].isReused) read(1);
    for (let channel = 1; channel <= channelCount; channel++) if (strategies[channel].isReused) read(1);
    if (hasLowFrequency && isLowFrequencyReused) read(1);
  }
  if (noiseStrategy === 0) read(10);
  if (hasTransients) {
    for (let channel = 0; channel < channelCount; channel++) if (read(1)) read(18);
  }
  if (hasAttenuation) {
    for (let channel = 0; channel < channelCount; channel++) if (read(1)) read(5);
  }
  if (blockCount > 1 && read(1)) read((blockCount - 1) * (4 + Math.floor(Math.log2(frameSize - 2))));
  return { strategies, isCoupled: couplingUse[0], hasBlockSwitch, hasDither };
}

function readBandCount(read, firstSubBand, lastSubBand, defaults) {
  const isExplicit = read(1);
  let count = lastSubBand - firstSubBand;
  for (let subBand = firstSubBand + 1; subBand < lastSubBand; subBand++) {
    count -= isExplicit ? read(1) : defaults[subBand];
  }
  return count;
}

function readSpectralExtension(read, channelMode, channelCount) {
  const usesExtension = [];
  for (let channel = 1; channel <= channelCount; channel++) usesExtension[channel] = channelMode === 1 ? 1 : read(1);
  read(2);
  let first = read(3) + 2;
  if (first > 7) first += first - 7;
  let last = read(3) + 5;
  if (last > 7) last += last - 7;
  if (first >= last) return null;
  const bandCount = readBandCount(read, first, last, DEFAULT_EXTENSION_BANDS);
  for (let channel = 1; channel <= channelCount; channel++) if (usesExtension[channel]) read(7 + 6 * bandCount);
  return { usesExtension, firstBin: first * 12 + 25 };
}

function readCoupling(read, channelMode, channelCount, extension) {
  if (read(1)) return null;
  const isCoupled = [];
  for (let channel = 1; channel <= channelCount; channel++) isCoupled[channel] = channelMode === 2 ? 1 : read(1);
  const hasPhaseFlags = channelMode === 2 && read(1);
  const first = read(4);
  const last = extension ? (extension.firstBin - 37) / 12 : read(4) + 3;
  if (first >= last) return null;
  const bandCount = readBandCount(read, first, last, DEFAULT_COUPLING_BANDS);
  for (let channel = 1; channel <= channelCount; channel++) if (isCoupled[channel]) read(2 + 8 * bandCount);
  if (hasPhaseFlags) read(bandCount);
  return { isCoupled, firstBin: first * 12 + 37, lastBin: last * 12 + 37 };
}

function countRematrixBands(coupling, extension) {
  if (coupling && coupling.firstBin <= 61) return coupling.firstBin === 37 ? 2 : 3;
  return extension && extension.firstBin <= 61 ? 3 : 4;
}

function readEac3BandEnergy(bytes, header, output) {
  const read = createBitReader(bytes, 16);
  const stream = readStreamInformation(read, header.blockCount);
  const { channelMode, programCount } = stream;
  const channelCount = AC3_CHANNEL_COUNTS[channelMode];
  const frame = readFrameInformation(read, stream, channelCount, header.size);

  if (frame.hasBlockSwitch) read(channelCount);
  if (frame.hasDither) read(channelCount);
  for (let program = 0; program < programCount; program++) if (read(1)) read(8);
  let extension = null;
  if (read(1)) {
    extension = readSpectralExtension(read, channelMode, channelCount);
    if (!extension) return false;
  }
  let coupling = null;
  if (frame.isCoupled) {
    coupling = readCoupling(read, channelMode, channelCount, extension);
    if (!coupling) return false;
  }
  if (channelMode === 2) read(countRematrixBands(coupling, extension));

  const lastBins = [];
  for (let channel = 1; channel <= channelCount; channel++) {
    if (!frame.strategies[channel].first) return false;
    if (coupling?.isCoupled[channel]) lastBins[channel] = coupling.firstBin;
    else if (extension?.usesExtension[channel]) lastBins[channel] = extension.firstBin;
    else lastBins[channel] = 73 + 3 * read(6);
  }
  const spectrum = new Float64Array(256);
  if (coupling && frame.strategies[0].first) {
    const step = 1 << (frame.strategies[0].first - 1);
    const groups = (coupling.lastBin - coupling.firstBin) / (3 * step);
    if (!addExponentGroups(read, spectrum, groups, step, coupling.firstBin, read(4) * 2)) return false;
  }
  for (let channel = 1; channel <= channelCount; channel++) {
    const step = 1 << (frame.strategies[channel].first - 1);
    const groups = Math.floor((lastBins[channel] - 1 + 3 * (step - 1)) / (3 * step));
    if (!addExponentGroups(read, spectrum, groups, step, 1, read(4))) return false;
    read(2);
  }
  writeBandEnergy(spectrum, output);
  return true;
}
