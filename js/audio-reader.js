const AC3_CODEC = 'A_AC3';
const EAC3_CODEC = 'A_EAC3';
const DOLBY_CODECS = new Set([AC3_CODEC, EAC3_CODEC]);
const READ_WINDOW = 8 * 1024 * 1024;
const DECODE_SAMPLE_RATE = 24000;
const DECODE_SECONDS = 40;
const FFT_SIZE = 1024;
const FFT_HOP = DECODE_SAMPLE_RATE * FRAME_SECONDS;
const SILENCE_DECIBELS = -150;
const MINIMUM_COVERAGE = 0.3;

class AudioUnavailableError extends Error {}

function createFileReader(file) {
  let buffer = new Uint8Array(0);
  let bufferStart = 0;
  return async (position, length) => {
    if (position < bufferStart || position + length > bufferStart + buffer.length) {
      const slice = file.slice(position, position + Math.max(length, READ_WINDOW));
      buffer = new Uint8Array(await slice.arrayBuffer());
      bufferStart = position;
    }
    return buffer.subarray(position - bufferStart, position - bufferStart + length);
  };
}

function createSpectrumAnalyzer() {
  const half = FFT_SIZE / 2;
  const bits = Math.log2(FFT_SIZE);
  const window = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((i * Math.PI) / half));
  const cosine = Float64Array.from({ length: half }, (_, i) => Math.cos((i * Math.PI) / half));
  const sine = Float64Array.from({ length: half }, (_, i) => -Math.sin((i * Math.PI) / half));
  const reversed = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
    let result = 0;
    for (let bit = 0; bit < bits; bit++) result = (result << 1) | ((i >> bit) & 1);
    return result;
  });
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  const spectrum = new Float64Array(256);

  return (samples, start) => {
    for (let i = 0; i < FFT_SIZE; i++) {
      real[reversed[i]] = samples[start + i] * window[i];
      imaginary[i] = 0;
    }
    for (let size = 1; size < FFT_SIZE; size *= 2) {
      const twiddleStep = half / size;
      for (let block = 0; block < FFT_SIZE; block += 2 * size) {
        for (let i = 0; i < size; i++) {
          const top = block + i;
          const bottom = top + size;
          const twiddle = i * twiddleStep;
          const re = real[bottom] * cosine[twiddle] - imaginary[bottom] * sine[twiddle];
          const im = real[bottom] * sine[twiddle] + imaginary[bottom] * cosine[twiddle];
          real[bottom] = real[top] - re;
          imaginary[bottom] = imaginary[top] - im;
          real[top] += re;
          imaginary[top] += im;
        }
      }
    }
    for (let bin = 0; bin < FFT_SIZE / 8; bin++) {
      let energy = 0;
      for (let i = 4 * bin; i < 4 * bin + 4; i++) energy += real[i] ** 2 + imaginary[i] ** 2;
      spectrum[bin] = energy / half ** 2;
    }
    return spectrum;
  };
}

function createBandAnalyzer(duration) {
  const frameCount = Math.ceil(duration / FRAME_SECONDS) + 40;
  const energy = new Float32Array(frameCount * BAND_COUNT).fill(NaN);
  const bands = new Float32Array(BAND_COUNT);
  const analyzeSpectrum = createSpectrumAnalyzer();
  let track = null;
  let pending = [];
  let pendingStart = 0;
  let failedDecodes = 0;
  let successfulDecodes = 0;

  const store = (seconds) => {
    const frame = Math.round(seconds / FRAME_SECONDS);
    if (frame >= 0 && frame < frameCount) energy.set(bands, frame * BAND_COUNT);
  };

  const pushDolby = (seconds, data) => {
    let position = 0;
    let time = seconds;
    while (position + 8 < data.length) {
      const isEnhanced = isEac3(data, position);
      const header = isEnhanced ? readEac3Header(data, position) : readAc3Header(data, position);
      if (!header) {
        position++;
        continue;
      }
      const frame = data.subarray(position, position + header.size + 8);
      const isMeasured = isEnhanced
        ? header.isMain && readEac3BandEnergy(frame, header, bands)
        : readAc3BandEnergy(frame, bands);
      if (isMeasured) store(time);
      time += header.duration;
      position += header.size;
    }
  };

  const analyzeSamples = (seconds, samples) => {
    for (let start = 0; start + FFT_SIZE <= samples.length; start += FFT_HOP) {
      writeBandEnergy(analyzeSpectrum(samples, start), bands);
      store(seconds + start / DECODE_SAMPLE_RATE);
    }
  };

  const decodePending = async () => {
    if (!pending.length) return;
    const clusters = new Map();
    for (const { clusterTimestamp, data } of pending) {
      if (!clusters.has(clusterTimestamp)) clusters.set(clusterTimestamp, []);
      clusters.get(clusterTimestamp).push(data);
    }
    pending = [];
    const file = concatBytes(
      track.header,
      ...[...clusters].map(([timestamp, blocks]) => buildCluster(timestamp, blocks)),
    );
    let audio;
    try {
      audio = await new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE).decodeAudioData(file.buffer);
    } catch {
      failedDecodes++;
      if (failedDecodes > 2 && !successfulDecodes) throw new AudioUnavailableError(track.codec);
      return;
    }
    successfulDecodes++;
    const mixed = audio.getChannelData(0).slice();
    for (let channel = 1; channel < Math.min(3, audio.numberOfChannels); channel++) {
      const samples = audio.getChannelData(channel);
      for (let i = 0; i < mixed.length; i++) mixed[i] += samples[i];
    }
    analyzeSamples(pendingStart, mixed);
  };

  return {
    open(info) {
      track = info;
    },
    async push(seconds, data, clusterTimestamp) {
      if (DOLBY_CODECS.has(track.codec)) {
        pushDolby(seconds, data);
        return;
      }
      if (!pending.length) pendingStart = seconds;
      pending.push({ clusterTimestamp, data });
      if (seconds - pendingStart >= DECODE_SECONDS) await decodePending();
    },
    async finish() {
      await decodePending();
      const measured = energy.reduce((count, value) => count + (Number.isNaN(value) ? 0 : 1), 0);
      if (measured < energy.length * MINIMUM_COVERAGE) throw new AudioUnavailableError(track.codec);
      for (let i = 0; i < energy.length; i++) {
        if (Number.isNaN(energy[i])) energy[i] = i < BAND_COUNT ? SILENCE_DECIBELS : energy[i - BAND_COUNT];
      }
      return energy;
    },
  };
}

async function readBandEnergy(file, duration, onProgress) {
  const analyzer = createBandAnalyzer(duration);
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  let isStopped = false;
  let lastPause = performance.now();
  const shouldStop = async (progress) => {
    if (performance.now() - lastPause > 40) {
      isStopped = onProgress(progress) === false;
      await nextTask();
      lastPause = performance.now();
    }
    return isStopped;
  };

  if (signature[0] === 0x1a && signature[1] === 0x45) await demuxMatroska(file, analyzer, shouldStop);
  else if (/ftyp|moov|mdat|wide|free/.test(readType(signature, 4))) await demuxMp4(file, analyzer, shouldStop);
  else throw new AudioUnavailableError('container');
  return isStopped ? null : analyzer.finish();
}
