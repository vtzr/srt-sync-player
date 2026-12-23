# SRT Sync Player

A local video player that times external `.srt` subtitles to the speech in the video.

Many subtitle files start in sync and drift later, or were made for a different cut. SRT Sync Player reads the audio track, finds where people are speaking and moves each line to match. Anything still off can be fixed by hand, line by line.

Everything runs in the browser. Files are never uploaded or converted, so the video plays at its original quality.

## Features

- **Sync to audio:** times the whole subtitle file, including offsets that keep changing.
- **Manual sync points:** click **Now** when a line starts. The surrounding lines are recalculated.
- **Fine tuning:** shift subtitles by 50 ms or 500 ms, or type an exact offset.
- **Frame stepping:** land on the exact frame where a line begins.
- **Subtitle styles:** two presets, plus font, size, weight, color, edge, background and position.
- **Export:** save the corrected timing as a new `.srt` file.
- **Saved progress:** timing, style and playback position are kept in the browser.

## Getting started

Download or clone the repository and open `index.html` in a Chromium-based browser. There is nothing to install or build.

```sh
git clone https://github.com/vtzr/srt-sync-player.git
```

1. Drop a video and its `.srt` file on the page.
2. Open **Subtitles** and click **Sync to audio**.
3. If a line is still off, pause where it starts and click **Now** next to it.
4. Click **Save .srt** to export the result.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` or `K` | Play or pause |
| `←` / `→` | Skip 5 seconds |
| `Shift` + `←` / `→` | Skip 10 seconds |
| `,` or `;` / `.` | Previous or next frame |
| `↑` / `↓` | Volume |
| `M` | Mute |
| `F` | Fullscreen |
| `S` | Subtitle panel |
| `G` / `H` | Show subtitles 50 ms earlier or later |
| `Shift` + `G` / `H` | Show subtitles 500 ms earlier or later |

## Supported files

| Type | Formats |
| --- | --- |
| Video | Whatever the browser can play, usually H.264 in MP4, MKV, MOV or WebM |
| Audio sync containers | MKV, WebM, MP4, MOV |
| Audio sync codecs | AC-3, AAC, MP3, Opus, Vorbis, FLAC |
| Subtitles | SRT in UTF-8, UTF-16 or Windows-1252 |

E-AC-3, DTS and TrueHD audio cannot be analyzed. The player shows an FFmpeg command that converts only the audio track. Fragmented MP4 files are not supported by audio sync.

Audio sync is an estimate. Translated subtitles rarely match speech exactly, and music or crowd noise can move some lines by a second or more.

## Project structure

```text
index.html             Page markup
css/styles.css         Styles
js/storage.js          Browser storage access
js/dom.js              Shared elements, formatting and notices
js/srt.js              SRT parsing, rendering and export
js/point-map.js        Timing from manual sync points
js/audio-features.js   Speech features from band energy
js/ac3.js              AC-3 band energy reader
js/aligner.js          Subtitle to speech alignment
js/matroska.js         MKV and WebM audio reader
js/mp4.js              MP4 and MOV audio reader
js/audio-reader.js     Audio decoding and spectrum analysis
js/sync.js             Sync state, undo and saved adjustments
js/cue-list.js         Subtitle list
js/appearance.js       Subtitle styles
js/playback.js         Playback and on-screen subtitles
js/main.js             File loading, shortcuts and event wiring
tests/                 Unit tests
```

See [How it works](docs/how-it-works.md) for the sync algorithm.

## Development

Edit the files and reload the page. The unit tests need Node.js 20 or later:

```sh
npm test
```
