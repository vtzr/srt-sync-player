const EBML = {
  HEADER: 0x1a45dfa3,
  DOC_TYPE: 0x4282,
  DOC_TYPE_VERSION: 0x4287,
  DOC_TYPE_READ_VERSION: 0x4285,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMESTAMP_SCALE: 0x2ad7b1,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_UID: 0x73c5,
  TRACK_TYPE: 0x83,
  FLAG_DEFAULT: 0x88,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  AUDIO: 0xe1,
  SAMPLING_FREQUENCY: 0xb5,
  CHANNELS: 0x9f,
  CONTENT_ENCODINGS: 0x6d80,
  CONTENT_COMPRESSION: 0x5034,
  CONTENT_COMPRESSION_SETTINGS: 0x4255,
  CLUSTER: 0x1f43b675,
  TIMESTAMP: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
};
const AUDIO_TRACK_TYPE = 2;
const DEFAULT_TIMESTAMP_SCALE = 1000000;
const UNKNOWN_SIZE_SEGMENT = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

const toCharCodes = (text) => [...text].map((character) => character.charCodeAt(0));

function concatBytes(...parts) {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let position = 0;
  for (const part of parts) {
    result.set(part, position);
    position += part.length;
  }
  return result;
}

function encodeUnsigned(value, length = 4) {
  const bytes = [];
  for (let i = length - 1; i >= 0; i--) bytes.push(Math.floor(value / 256 ** i) & 255);
  return bytes;
}

function encodeId(id) {
  const bytes = encodeUnsigned(id);
  return bytes.slice(bytes.findIndex((byte) => byte));
}

function encodeElement(id, ...content) {
  const body = concatBytes(...content);
  return concatBytes(encodeId(id), [0x01], encodeUnsigned(body.length, 7), body);
}

const decodeUnsigned = (bytes) => bytes.reduce((value, byte) => value * 256 + byte, 0);

function readVariableInteger(bytes, position, keepMarker = false) {
  const first = bytes[position];
  let length = 1;
  while (length < 9 && !(first & (128 >> (length - 1)))) length++;
  if (length > 8) return { length: 1, value: 0 };
  const mask = 127 >> (length - 1);
  let value = keepMarker ? first : first & mask;
  let isUnknown = !keepMarker && value === mask;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[position + i];
    if (bytes[position + i] !== 255) isUnknown = false;
  }
  return { length, value: isUnknown ? null : value };
}

function* readElements(bytes) {
  let position = 0;
  while (position < bytes.length - 1) {
    const id = readVariableInteger(bytes, position, true);
    const size = readVariableInteger(bytes, position + id.length);
    const start = position + id.length + size.length;
    const end = start + (size.value ?? bytes.length);
    yield { id: id.value, data: bytes.subarray(start, end), raw: bytes.subarray(position, end) };
    position = end;
  }
}

function findStrippedHeader(contentEncodings) {
  for (const encoding of readElements(contentEncodings)) {
    for (const child of readElements(encoding.data)) {
      if (child.id !== EBML.CONTENT_COMPRESSION) continue;
      for (const setting of readElements(child.data)) {
        if (setting.id === EBML.CONTENT_COMPRESSION_SETTINGS) return [...setting.data];
      }
    }
  }
  return [];
}

function readTrackEntry(element) {
  const track = { isDefault: true, strippedHeader: [], raw: element.raw.slice() };
  for (const { id, data } of readElements(element.data)) {
    if (id === EBML.TRACK_NUMBER) track.number = decodeUnsigned(data);
    if (id === EBML.TRACK_TYPE) track.type = decodeUnsigned(data);
    if (id === EBML.CODEC_ID) track.codec = String.fromCharCode(...data).replace(/\0/g, '');
    if (id === EBML.FLAG_DEFAULT) track.isDefault = decodeUnsigned(data) === 1;
    if (id === EBML.CONTENT_ENCODINGS) track.strippedHeader = findStrippedHeader(data);
  }
  return track;
}

function buildMatroskaHeader(ebmlHeader, timestampScale, trackEntry) {
  return concatBytes(
    ebmlHeader,
    UNKNOWN_SIZE_SEGMENT,
    encodeElement(EBML.INFO, encodeElement(EBML.TIMESTAMP_SCALE, encodeUnsigned(timestampScale))),
    encodeElement(EBML.TRACKS, trackEntry),
  );
}

function buildAudioMatroskaHeader({ codec, codecPrivate, sampleRate, channels }) {
  const frequency = new Uint8Array(8);
  new DataView(frequency.buffer).setFloat64(0, sampleRate);
  const ebmlHeader = encodeElement(
    EBML.HEADER,
    encodeElement(EBML.DOC_TYPE, toCharCodes('matroska')),
    encodeElement(EBML.DOC_TYPE_VERSION, [4]),
    encodeElement(EBML.DOC_TYPE_READ_VERSION, [2]),
  );
  const trackEntry = encodeElement(
    EBML.TRACK_ENTRY,
    encodeElement(EBML.TRACK_NUMBER, [1]),
    encodeElement(EBML.TRACK_UID, [1]),
    encodeElement(EBML.TRACK_TYPE, [AUDIO_TRACK_TYPE]),
    encodeElement(EBML.CODEC_ID, toCharCodes(codec)),
    codecPrivate.length ? encodeElement(EBML.CODEC_PRIVATE, codecPrivate) : [],
    encodeElement(
      EBML.AUDIO,
      encodeElement(EBML.SAMPLING_FREQUENCY, frequency),
      encodeElement(EBML.CHANNELS, [channels]),
    ),
  );
  return buildMatroskaHeader(ebmlHeader, DEFAULT_TIMESTAMP_SCALE, trackEntry);
}

function buildCluster(timestamp, blocks) {
  return encodeElement(
    EBML.CLUSTER,
    encodeElement(EBML.TIMESTAMP, encodeUnsigned(timestamp, 6)),
    ...blocks.map((block) => encodeElement(EBML.SIMPLE_BLOCK, block)),
  );
}

async function demuxMatroska(file, analyzer, shouldStop) {
  const read = createFileReader(file);
  const containers = new Set([EBML.SEGMENT, EBML.CLUSTER, EBML.BLOCK_GROUP]);
  let position = 0;
  let timestampScale = DEFAULT_TIMESTAMP_SCALE;
  let clusterTimestamp = 0;
  let ebmlHeader = null;
  let track = null;

  while (position < file.size - 2) {
    const head = await read(position, 12);
    if (head.length < 3) break;
    const id = readVariableInteger(head, 0, true);
    const size = readVariableInteger(head, id.length);
    const headLength = id.length + size.length;
    const dataStart = position + headLength;
    if (containers.has(id.value)) {
      position = dataStart;
      continue;
    }
    if (size.value === null) throw new AudioUnavailableError('container');

    if (id.value === EBML.HEADER) {
      ebmlHeader = (await read(position, headLength + size.value)).slice();
    } else if (id.value === EBML.INFO) {
      for (const element of readElements(await read(dataStart, size.value))) {
        if (element.id === EBML.TIMESTAMP_SCALE) timestampScale = decodeUnsigned(element.data);
      }
    } else if (id.value === EBML.TRACKS && !track) {
      const tracks = [...readElements(await read(dataStart, size.value))]
        .filter((element) => element.id === EBML.TRACK_ENTRY)
        .map(readTrackEntry)
        .filter((entry) => entry.type === AUDIO_TRACK_TYPE);
      track = tracks.find((entry) => entry.isDefault) ?? tracks[0];
      if (!track) throw new AudioUnavailableError('missing');
      analyzer.open({ codec: track.codec, header: buildMatroskaHeader(ebmlHeader, timestampScale, track.raw) });
    } else if (id.value === EBML.TIMESTAMP) {
      clusterTimestamp = decodeUnsigned(await read(dataStart, size.value));
    } else if ((id.value === EBML.SIMPLE_BLOCK || id.value === EBML.BLOCK) && track) {
      const trackNumber = readVariableInteger(await read(dataStart, Math.min(size.value, 8)), 0);
      if (trackNumber.value === track.number) {
        const block = await read(dataStart, size.value);
        const relative = ((block[trackNumber.length] << 24) >> 16) | block[trackNumber.length + 1];
        const seconds = ((clusterTimestamp + relative) * timestampScale) / 1e9;
        const data =
          track.codec === AC3_CODEC
            ? concatBytes(track.strippedHeader, block.subarray(trackNumber.length + 3))
            : block.slice();
        await analyzer.push(seconds, data, clusterTimestamp);
      }
    }
    position = dataStart + size.value;
    if (await shouldStop(position / file.size)) return;
  }
  if (!track) throw new AudioUnavailableError('missing');
}
