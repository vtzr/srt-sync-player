const MP3_OBJECT_TYPES = new Set([0x69, 0x6b]);
const CLUSTER_MILLISECONDS = 20000;

const readUint16 = (bytes, position) => (bytes[position] << 8) | bytes[position + 1];
const readUint32 = (bytes, position) => readUint16(bytes, position) * 65536 + readUint16(bytes, position + 2);
const readUint64 = (bytes, position) => readUint32(bytes, position) * 4294967296 + readUint32(bytes, position + 4);
const readType = (bytes, position) => String.fromCharCode(...bytes.subarray(position, position + 4));

function readBoxHeader(bytes, position, available) {
  let size = readUint32(bytes, position);
  let headerSize = 8;
  if (size === 1) {
    size = readUint64(bytes, position + 8);
    headerSize = 16;
  }
  if (size < headerSize) size = available;
  return { type: readType(bytes, position + 4), size, headerSize };
}

function* readBoxes(bytes) {
  let position = 0;
  while (position + 8 <= bytes.length) {
    const { type, size, headerSize } = readBoxHeader(bytes, position, bytes.length - position);
    yield { type, data: bytes.subarray(position + headerSize, position + size) };
    position += size;
  }
}

function findBox(bytes, ...path) {
  let current = bytes;
  for (const type of path) {
    if (!current) return undefined;
    current = [...readBoxes(current)].find((box) => box.type === type)?.data;
  }
  return current;
}

function findNestedBox(bytes, type) {
  const code = toCharCodes(type);
  for (let i = 4; i < bytes.length - 4; i++) {
    if (code.every((value, j) => bytes[i + j] === value)) {
      return bytes.subarray(i + 4, i - 4 + readUint32(bytes, i - 4));
    }
  }
  return undefined;
}

function readElementaryStream(descriptor) {
  let position = 4;
  let objectType = 0;
  const readLength = () => {
    let length = 0;
    let byte;
    do {
      byte = descriptor[position++];
      length = (length << 7) | (byte & 127);
    } while (byte & 128);
    return length;
  };
  while (position < descriptor.length) {
    const tag = descriptor[position++];
    const length = readLength();
    if (tag === 3) {
      const flags = descriptor[position + 2];
      position += 3 + (flags & 128 ? 2 : 0) + (flags & 32 ? 2 : 0);
      if (flags & 64) position += 1 + descriptor[position];
    } else if (tag === 4) {
      objectType = descriptor[position];
      position += 13;
    } else if (tag === 5) {
      return { objectType, codecPrivate: [...descriptor.subarray(position, position + length)] };
    } else {
      position += length;
    }
  }
  return { objectType, codecPrivate: [] };
}

function readAudioFormat(sampleTable) {
  const [entry] = readBoxes(findBox(sampleTable, 'stsd').subarray(8));
  const version = readUint16(entry.data, 8);
  const channels = readUint16(entry.data, 16) || 2;
  const sampleRate = readUint16(entry.data, 24) || 48000;
  if (entry.type === 'ac-3') return { codec: AC3_CODEC, codecPrivate: [], channels, sampleRate };
  if (entry.type === 'ec-3') return { codec: EAC3_CODEC, codecPrivate: [], channels, sampleRate };
  if (entry.type !== 'mp4a') return { codec: entry.type, codecPrivate: [], channels, sampleRate };
  const descriptor = findNestedBox(entry.data.subarray(28 + (version === 1 ? 16 : 0)), 'esds');
  if (!descriptor) throw new AudioUnavailableError(entry.type);
  const { objectType, codecPrivate } = readElementaryStream(descriptor);
  const codec = MP3_OBJECT_TYPES.has(objectType) ? 'A_MPEG/L3' : 'A_AAC';
  return { codec, codecPrivate, channels, sampleRate };
}

async function readMovieBox(file, read) {
  let position = 0;
  while (position < file.size - 8) {
    const head = concatBytes(await read(position, 16), new Uint8Array(16));
    const { type, size, headerSize } = readBoxHeader(head, 0, file.size - position);
    if (type === 'moov') return (await read(position + headerSize, size - headerSize)).slice();
    position += size;
  }
  throw new AudioUnavailableError('container');
}

function findAudioMedia(movie) {
  for (const box of readBoxes(movie)) {
    if (box.type !== 'trak') continue;
    const media = findBox(box.data, 'mdia');
    const handler = findBox(media, 'hdlr');
    if (handler && readType(handler, 8) === 'soun') return media;
  }
  throw new AudioUnavailableError('missing');
}

function* readSampleTimes(timeToSample) {
  const entryCount = readUint32(timeToSample, 4);
  let time = 0;
  for (let entry = 0; entry < entryCount; entry++) {
    const count = readUint32(timeToSample, 8 + entry * 8);
    const duration = readUint32(timeToSample, 12 + entry * 8);
    for (let i = 0; i < count; i++) {
      yield time;
      time += duration;
    }
  }
}

async function demuxMp4(file, analyzer, shouldStop) {
  const read = createFileReader(file);
  const media = findAudioMedia(await readMovieBox(file, read));
  const mediaHeader = findBox(media, 'mdhd');
  const timescale = readUint32(mediaHeader, mediaHeader[0] ? 20 : 12);
  const sampleTable = findBox(media, 'minf', 'stbl');
  const format = readAudioFormat(sampleTable);
  analyzer.open({ codec: format.codec, header: buildAudioMatroskaHeader(format) });

  const sizes = findBox(sampleTable, 'stsz');
  const fixedSize = readUint32(sizes, 4);
  const sampleCount = readUint32(sizes, 8);
  if (!sampleCount) throw new AudioUnavailableError('container');
  const sizeOf = (sample) => fixedSize || readUint32(sizes, 12 + sample * 4);
  const shortOffsets = findBox(sampleTable, 'stco');
  const longOffsets = findBox(sampleTable, 'co64');
  const chunkCount = readUint32(shortOffsets ?? longOffsets, 4);
  const chunkOffset = (chunk) =>
    shortOffsets ? readUint32(shortOffsets, 8 + chunk * 4) : readUint64(longOffsets, 8 + chunk * 8);
  const chunkGroups = findBox(sampleTable, 'stsc');
  const groupCount = readUint32(chunkGroups, 4);
  const sampleTimes = readSampleTimes(findBox(sampleTable, 'stts'));

  let sample = 0;
  let group = 0;
  for (let chunk = 0; chunk < chunkCount && sample < sampleCount; chunk++) {
    while (group + 1 < groupCount && readUint32(chunkGroups, 8 + (group + 1) * 12) <= chunk + 1) group++;
    const lastSample = Math.min(sampleCount, sample + readUint32(chunkGroups, 12 + group * 12));
    let chunkSize = 0;
    for (let i = sample; i < lastSample; i++) chunkSize += sizeOf(i);
    const data = await read(chunkOffset(chunk), chunkSize);
    let position = 0;
    for (; sample < lastSample; sample++) {
      const seconds = (sampleTimes.next().value ?? 0) / timescale;
      const payload = data.slice(position, position + sizeOf(sample));
      position += payload.length;
      const milliseconds = Math.round(seconds * 1000);
      const clusterTimestamp = Math.floor(milliseconds / CLUSTER_MILLISECONDS) * CLUSTER_MILLISECONDS;
      const relative = milliseconds - clusterTimestamp;
      const block = DOLBY_CODECS.has(format.codec)
        ? payload
        : concatBytes([0x81, relative >> 8, relative & 255, 0x80], payload);
      await analyzer.push(seconds, block, clusterTimestamp);
    }
    if (await shouldStop((chunk + 1) / chunkCount)) return;
  }
}
