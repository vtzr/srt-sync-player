# SRT Sync Player

[![Test](https://github.com/vtzr/srt-sync-player/actions/workflows/test.yml/badge.svg)](https://github.com/vtzr/srt-sync-player/actions/workflows/test.yml)

A local video player that times external subtitles to the speech in the video.

**[Open the player](https://srt-sync-player.vercel.app)**

![Player with two subtitle files on screen and the sync panel open](docs/screenshot.png)

Many subtitle files start in sync and drift later, or were made for a different cut. SRT Sync Player reads the audio track, finds where people are speaking and moves each line to match. Anything still off can be fixed by hand, line by line.

Everything runs in the browser. Files are never uploaded or converted, so the video plays at its original quality.

## Features

- **Sync to audio:** times the whole subtitle file, including offsets that keep changing.
- **Review:** marks the passages where the audio match is uncertain and jumps from one to the next.
- **Manual sync points:** click **Now** or press `N` when a line starts. The surrounding lines are recalculated.
- **Fine tuning:** shift subtitles by 50 ms or 500 ms, or type an exact offset.
- **Frame stepping:** land on the exact frame where a line begins.
- **Two subtitles at once:** show a second file above the first or at the top of the screen. Each has its own timing.
- **Subtitle styles:** two presets, plus font, size, weight, color, edge, background and position.
- **Export:** save the corrected timing as a new `.srt` file.
- **Saved progress:** timing, style, volume and playback position are kept in the browser.
- **Works offline:** install it from the browser menu to use it as an app.

## Getting started

Use the [online player](https://srt-sync-player.vercel.app) in a Chromium-based browser, or clone the repository and open `index.html`. There is nothing to install or build.

```sh
git clone https://github.com/vtzr/srt-sync-player.git
```

1. Drop a video and one or two subtitle files on the page.
2. Open **Subtitles** and click **Sync to audio**.
3. Click **Check** to go through the passages that may be off. Choose **Looks right**, or pause where a line starts and click **Now** next to it.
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
| `N` | The nearest line starts now |
| `C` / `Shift` + `C` | Next or previous passage to check |
| `Y` | The passage looks right |
| `G` / `H` | Show subtitles 50 ms earlier or later |
| `Shift` + `G` / `H` | Show subtitles 500 ms earlier or later |
| `Ctrl` + `Z` | Undo |
| `?` | List of shortcuts |

## Supported files

| Type | Formats |
| --- | --- |
| Video | Whatever the browser can play, usually H.264 in MP4, MKV, MOV or WebM |
| Audio sync containers | MKV, WebM, MP4, MOV |
| Audio sync codecs | AC-3, E-AC-3, AAC, MP3, Opus, Vorbis, FLAC |
| Subtitles | SRT, VTT, ASS and SSA in UTF-8, UTF-16 or Windows-1252 |

DTS and TrueHD audio cannot be analyzed. The player shows an FFmpeg command that converts only the audio track. Fragmented MP4 files are not supported by audio sync.

ASS and SSA files keep their text, italics and top or bottom placement. Fonts, colors and effects are ignored.

Audio sync is an estimate, and the review does not catch every mistake. Translated subtitles rarely match speech exactly, and music or crowd noise can move some lines by a second or more.

## Project structure

```text
index.html             Page markup
css/styles.css         Styles
service-worker.js      Offline cache
manifest.webmanifest   App name and icons
js/storage.js          Browser storage access
js/dom.js              Shared elements, formatting and notices
js/srt.js              SRT parsing, rendering and export
js/subtitle-formats.js VTT, ASS and SSA parsing
js/point-map.js        Timing from manual sync points
js/audio-features.js   Speech features from band energy
js/ac3.js              AC-3 band energy reader
js/eac3.js             E-AC-3 band energy reader
js/aligner.js          Subtitle to speech alignment and doubt estimate
js/matroska.js         MKV and WebM audio reader
js/mp4.js              MP4 and MOV audio reader
js/audio-reader.js     Audio decoding and spectrum analysis
js/tracks.js           State of the open subtitle files
js/sync.js             Sync state, undo and saved adjustments
js/cue-list.js         Subtitle list
js/review.js           Review of uncertain passages
js/appearance.js       Subtitle styles
js/playback.js         Playback and on-screen subtitles
js/main.js             File loading, shortcuts and event wiring
js/install.js          Service worker registration
tests/                 Unit tests
```

See [How it works](docs/how-it-works.md) for the sync algorithm.

## Development

Edit the files and reload the page. The unit tests need Node.js 20 or later:

```sh
npm test
```

## License

[MIT](LICENSE)
