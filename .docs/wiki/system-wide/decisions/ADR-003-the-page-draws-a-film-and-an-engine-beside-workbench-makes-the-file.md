# ADR-003: The page draws a film, and an engine beside Workbench makes the file

**Status**: Accepted
**Date**: 2026-12-24
**Story**: BEN-20

## Context
- The finished file has to look like the preview, also without a video chip, and speech has to be written down on the member's own computer. Three proofs settled what reading couldn't.

## Decision
- The page draws every picture, for the preview and the export, and encodes stretches of H.264 on the video chip. Without one it hands over whole pictures for x264.
- An Electron `utilityProcess` starts ffmpeg and whisper.cpp, which come as a signed download of their own. It mixes the sound and joins the stretches. All of it needs Workbench's window.

| Proof | Chosen | Measured | How sure |
| --- | --- | --- | --- |
| Pictures to the encoder, 60 s of 1080p at 60 | The page encodes | 28.3 s. Whole pictures over a port to ffmpeg: 36.2 s with NVIDIA's encoder, 60.5 s with x264 on a busy computer. Over POST: 98.2 s. No fault in any | One run each on a quiet computer, one Windows laptop (Core i9-11900H, Intel UHD, RTX 3080). Faster in every pair. Another build of ffmpeg 8.1 than the one we publish. No AMD, no Linux. With the published one, a film of 19 min in 1080p at 30 with 163 cuts took 4 min 46 s |
| Speech model | Whisper small q8_0 | Five English recordings, 197 min, whole, six threads, no graphics card, other programs at 7 of 100 of the processor. 96.0 of 100 words as large-v3 writes them (95.5 to 96.8), and an hour takes 11.1 min (10.4 to 12.3). small q5_1: 95.9 and 13.9 min (13.2 to 15.2). base q5_1: 94.0. In Workbench itself, with eight threads and somebody at work beside it, a recording of 82 min took 14.9 min | Words: sure. The limit of 15 min: sure on this laptop, whose processor has eight cores. A slower computer was not measured |
| Pauses over 0.7 s | Stretches under -35 dB, or a little over the noise where that is louder, without a word in them | 99.4 of 100 that ffmpeg counts in the same recordings. The aim is 95 | Sure |
| Where words begin and end | The edges of a part chosen together, see [Words](../architecture.md#video-editing) | Of 100 cuts of one word, so many lose at most 40 ms of the neighbours and leave at most 40 ms of the word: made speech 90, people in meetings 61. With the quietest 10 ms within 120 ms of each heard time: 64 and 51. The join is 3 to 4 dB louder. About 2 s more for an hour | Made speech: sure, its edges are known to about 25 ms. People: **likely**, the times of the AMI corpus are themselves off beside silences |
| "Um" and "uh" | A prompt full of them, English only | The product owner marked 61 in five recordings, 3 min of each. The engine found 59, so 96.7 of 100, and the aim is 90. It wrote down 14 more that weren't marked, and a second speech program had heard all but about two of the engine's there. People in meetings (AMI corpus, 243 marked): 84.0 found, 6.8 wrong | Found: sure for clear recordings, lower where people talk in a meeting. Wrong: by the marks alone the 14 would be 19 of 100 and over the 10 that were allowed, but the second program says that nearly all of them are there |

## Alternatives Considered
- **ffmpeg draws the film**: a second drawing path, and the file could look unlike the preview.
- **The main process does the work**: mixing sound would hold up the window.
- **Whisper small q5_1**: 71 MiB less to download, as many words right, but a quarter slower, and one recording took over 15 min an hour.
- **cohere-transcribe for "um"**: 96.7 found and 7.8 wrong on the same people, for 516 MB more and without word times. Not needed, because the prompt passed the product owner's marks.

## Consequences
- Pro: one drawing path, and a crash of the engine leaves the window alone.
- Con: an export ends with Workbench, and waits while no signed-in page of Benevox is there to draw it.
- Con: about 400 MB to download, with GPL programs. The source code of ffmpeg and of every library inside it is published beside them.
