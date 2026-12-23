# How it works

## Reading the audio

The player reads the container directly and extracts only the audio track. The video is never decoded for this step.

The audio is reduced to the energy of eight frequency bands every 32 ms:

- **AC-3 and E-AC-3:** the energy comes from the exponents in the first block of each frame. Most Chromium browsers cannot decode these formats, so this works without a decoder.
- **Other codecs:** packets are repackaged into short audio-only files, decoded by the browser and analyzed with an FFT.

## Finding speech

Each band produces three kinds of features: loudness relative to the surrounding 20 seconds, short-term modulation and sustained level.

The first estimate assumes that speech is loud in the mid bands. Subtitles are aligned to that estimate, and a linear regression then learns which mix of features separates subtitled audio from the rest of the video. Alignment and learning repeat five times, which adapts the detector to each video.

## Aligning subtitles

Every line can move by up to 60 seconds around a starting offset. Dynamic programming picks the sequence of offsets that covers the most speech while keeping neighboring lines consistent. Changing the offset is cheaper across long pauses.

Common frame rate conversions are tried first, so the search also handles subtitles made for another frame rate.

## Finding uncertain lines

After the alignment, a forward and a backward pass give the best total score for every line at every offset. Offsets that score almost as well as the chosen one are plausible alternatives. The doubt of a line is the average distance to those alternatives, weighted by score and capped at 3 seconds.

Lines above 0.8 seconds are marked **may be off** and grouped into passages. A sync point in a passage runs the alignment again, which often settles the lines around it.

## Manual sync points

A sync point pins one line to an exact video time.

- **With audio sync:** points act as anchors, and the alignment runs again around them.
- **Without audio sync:** the timing is rebuilt from all points. The player looks for a constant speed difference first, then for cuts. If most intervals disagree, it treats the timing as drifting and interpolates between points.

The result does not depend on the order of the clicks, except that a new point replaces older ones that would reverse the order of the lines.

## Saved data

Adjustments are stored in `localStorage` and matched by video name, video size and subtitle content. The learned speech curve is kept only for the two most recently synced subtitles. Older adjustments still load, and new points then spread their correction between neighboring points.
