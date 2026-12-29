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

## Added on 25 December 2026, with BEN-21
Nothing above changed. A film now has a camera, pictures, clips, music, short sounds and a clean voice too, and four more proofs settled how its sound is made.

- **One list of sounds for both sides**: which file from which moment on, when in the film, how fast its clock runs, and lines of loudness. The page plays such a list, and the engine makes the file from the one in the order. Fades, music under speech and the loudness of a part are only lines, so neither side holds a rule that the other lacks.
- **One mixing file for both repositories**: `packages/video-engine/src/sound-mix.ts`, byte for byte the same in Benevox, with its SHA-256 in a test on each side.
- **The model that knows a voice from noise is part of the program**: RNNoise's own, `std.rnnn`, under the BSD 3-Clause license. The video tools are the same as before.

| Proof | Chosen | Measured | How sure |
| --- | --- | --- | --- |
| Where a camera's file stands | A search of our own, `line-up.ts`: first by how the loudness goes up and down, then by the sound itself. The answer is a start and the speed of the clock | A made pair of 31 min with 60 parts in a million between the clocks: at most 0.2 ms off at its start, middle and end, in 1.2 to 2.1 s (once 5.0) after 4 s of reading. A made voice of 31 min behind echo, a fan or a camera that ran for only a part: within 0.13 ms. Of 800 short pairs without a common sound, none was lined up | Made files: sure. No real camera's file was measured; the product owner left that for later. A made room with six echoes nearly as loud as the voice was not found, but nothing was ever put in a wrong place |
| Clean voice | ffmpeg's `arnndn` with that model, then `agate`, `deesser` and `dynaudnorm`. The aim: a fan 6, 12 and 20 dB further below the voice in Light, Medium and Strong | The sample with the made noise of a fan: 9.9, 15.6 and 23.6 dB. A real recording beside a loud fan: 9.6, 17.4 and 28.5. Sentences stand at most 3.8, 2.7 and 2.7 dB apart. Nothing moves by more than 0.23 ms. The speech model hears 100, 100 and 98.3 of 100 words of the sample as before | The values were chosen on the recordings that are named here. The aim of 98 words was missed in 7 of 12 cases on four other real recordings (lowest 93.9). By a larger model's text 95.5 of 100 of their words are right, and 95.2 as recorded. Where a recording's own noise is near -53 dB already, Strong gained only 13 to 15 dB. By ear, the sample was good in all three, before the gate was added. With the gate, on a real recording with a loud laptop fan close to the microphone, the fan was still heard well even in Strong: it is gone in the pauses, and under the words only about 2 dB quieter. A trial that first learns the fan's own sound took 6 to 7 dB of it there, and no difference was heard, so it wasn't built. More needs a larger voice model |
| -14 LUFS and no peak over -1 dB | How loud the film gets is reckoned from its files beforehand. The engine measures the finished sound with `ebur128` and makes it again, at most twice, when it is off by more than 0.5 dB | Ten films of 40 s to 30 min: at most 0.5 off without a second time. Two of 30 min had a peak of -0.9 dB. More or less loudness before the limiter left it there, and 0.2 dB less behind it was enough | Sure for these films. One voice in two microphones was reckoned 2.2 dB too loud. The file is set right, the preview is not |

**Turned down for it**
- **ffmpeg's `afftdn` for the noise**: it took 1.5 to 3.6 dB of the fan away and moved the sound by 25 ms.
- **A threshold in `dynaudnorm` in place of the gate**: the last 0.2 s of a sentence got 4 to 10 dB quieter.
- **A mixer of its own on each side, as before**: the preview and the file would be alike only for as long as somebody keeps both alike.
- **ffmpeg's `loudnorm` in the engine alone**: the preview could not sound like the file.

**What it costs**
- A change of the mixer is made in both repositories at once.
- A film that was reckoned wrongly has its sound made up to three times.

## Added on 26 December 2026, with BEN-22
The page still draws, and the engine still makes the file. What changed is how: a finished video is made of parts that are kept, so the next one makes only what changed. The engine no longer joins finished stretches, no longer makes all of the sound in one go, and no longer measures the finished sound to know how loud it is.

- **Parts are known by what they show or play**, never by where they stand. The page gives each stretch a key, and Workbench keeps the file by it. So Workbench still knows neither a cut nor a project, and an undone change, a copy, a cancelled export and work made ahead all go by the same rule.
- **What a recording has as it should be is copied out of it**, from a whole picture on, without encoding it again.
- **Pictures of several encoders stand in one file.** Each encoder's sets get numbers of their own, all of them stand in the one head, and a mark says before each run that a new picture begins.
- **The file is written in one pass**, while the last parts are still made. ffmpeg gets pictures and sound through one pipe and keeps the room for the head free. The head alone is changed, once, so that every set says the same colours and the film's rate.
- **The sound is made in parts of 60.8 seconds**, several at once, beside the pictures. Each says its energy, and from those Workbench reckons how loud the film is.
- **Every file is compared with what it was made of** before it gets its name. A wrong one is made once more with nothing copied.

| Proof | Chosen | Measured | How sure |
| --- | --- | --- | --- |
| One file from many encoders | Numbers of their own, one head, and a mark | Pictures that carry their own number, from the Intel and the NVIDIA chip, from x264, and out of made recordings like those of recording programs and phones. In Chrome, Windows' decoder and ffmpeg, each with and without the chip, every picture came once, in its order and equally bright. VLC 3.0.24 leaves out the last picture, as it does in a file of one encoder. Files joined by ffmpeg's `concat`, as before: 6 of 600 pictures wrong in ffmpeg and in Windows. A new head for each part: Chrome stops, and Windows loses 284 of 600. Sets between the pictures: VLC shows nothing, or the format forbids it. Without the mark VLC had 6 wrong | Sure for these players on one Windows computer. No AMD, no phone and no television. YouTube was not tried by then |
| Writing in one pass | `-moov_size` with 40 bytes for each picture and piece of sound and 64 KB more, the next pictures read while ffmpeg takes the last ones, and the head changed with the first picture alone | A film of 1.25 GB took 5.0 s in place of 7.0, and ffmpeg's part of it 1.3 in place of 2.9. The file was the same to the last byte | Sure |
| Sound in parts | Up to six at once, each mixed from 2 s before it on | 20 minutes: 14.8 to 16.8 s in place of 48.5 with a voice, 15.1 to 19.3 in place of 62.8 with a song too. Beside the sound that was made in one go, the 19 joins are as near as the rest: 38.8 dB in the middle of both, 28.9 at the worst join and 14.6 at the worst place elsewhere. -14.1 and -14.0 LUFS | Times: rough, on a busy computer, with one run before. Joins: sure |
| Comparing the file | Its table, and at most eight joins | All 160 joins of a film took 45 s, these places 1.6 to 2.4 s. A picture that is missing shows in the table, a damaged one and one that goes by another encoder's sets at the join | What lies between two joins is copied as it is, and nobody looks at it |

How long whole films take, before and after, stands in [Measured Times](../testing.md#how-long-a-finished-video-takes).

**Turned down for it**
- **Workbench compares two films and finds out what changed**: it would have to know cuts and everything that lies on a video.
- **The file waits for all of the sound**, because a wrong loudness changes every part: one spoken word took 20 to 22 s so, and 16 since each part goes in as soon as it is there. When the loudness was wrong, the file is begun anew.
- **`+faststart` for the head**: it writes all of the file twice.
- **Comparing decoded sound**: ffmpeg's decoder fills in noise by chance, so the encoded pieces are compared.

**What it costs**
- Up to 20 GB of parts on the disk, beside the 20 GB of what is worked out from files. They give way to an export.
- One file takes the sets of 18 different encoders, of which 14 may be recordings. Pictures of more are drawn.
- Newer video tools, another graphics driver, another Chromium or a change of the engine makes all parts worthless.
- A recording with few whole pictures gains less from copying, because a copied run can begin only with one.

## Added on 28 December 2026, with BEN-24
The page still draws every film, and the engine still makes the file. One thing of a film is now drawn elsewhere: a background or a transition may be a program, HTML that an agent wrote, and its pictures are made in a hidden window. The page asks for them one moment after another and lays them into the film like a photo.

- **Why a window of its own**: nobody here has read that code. It gets a sandboxed process with an empty session, no net, no link and no rights, and a port to the page is all it has. Closing the window ends the process, so code that never ends holds up nothing.
- **Why a hidden one, and not a frame in the page**: a browser paints a frame only while somebody sees it, and an export goes on while Workbench shows another site or is minimised.
- **How a picture is known to be the one of its moment**: Chromium paints the window's HTML into a canvas by itself (`CanvasDrawElement`, switched on in these windows alone).

| Trial, before it was built | Measured | How sure |
| --- | --- | --- |
| One picture of HTML in a frame of the page | 17 ms while the page is seen, 340 to 1,000 ms once Workbench shows another site or is minimised, also with the page kept awake | One Windows computer, one run each |
| The same in a hidden window, drawn off screen | 4 to 18 ms at any time | The same |

**Turned down for it**
- **A picture of the whole window** (`capturePage`): it doesn't say which moment it shows, and has no see-through parts.
- **An SVG with `foreignObject`**: it shows neither a canvas nor a video.
- **The program in the page itself**: the page has the member's sign-in and the link to this computer.

**What it costs**
- A hole in Chromium is the way out that is left, so Electron is raised after each of its security releases.
- Up to eight processes more for each page. One that takes over 2 GB is closed, and a still picture stands in for it. A part of a film that holds such a still is used once and not kept.
- It rests on a switch of Chromium that has no name for good yet. `tests/e2e/programs.spec.ts` fails with an Electron that paints no HTML.
