const createTrack = () => ({
  name: '',
  id: '',
  cues: [],
  points: [],
  baseOffset: 0,
  audioSync: null,
  speechCurve: null,
  undoStack: [],
  timeline: buildPointMap([], [], 0),
});

const session = {
  videoFile: null,
  tracks: [createTrack(), createTrack()],
};
let track = session.tracks[0];

const isSecondTrack = () => track === session.tracks[1];

function resetTrack(index) {
  const isActive = track === session.tracks[index];
  session.tracks[index] = createTrack();
  if (isActive) track = session.tracks[index];
}
