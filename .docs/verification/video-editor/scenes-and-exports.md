# Comparing and exporting a scene film

## Windows, 30 December 2026

The isolated Windows run of `pnpm exec playwright test --project=video --workers=1 kinds.spec.ts` passed seven cases. Each joined 60 frames over three stretches, including tests at 29.97 frames per second, checked the expected streams and rejected a shifted second stretch. The HDR run also checked the copy and the light-level metadata. These checks cover encoded data and timing. A check with an HDR display remains separate.

## Comparing a finished film

The Windows run read 100 project PNGs in order beside the corresponding frames of the 32-second MP4 at 30 frames per second, 1280 by 720 pixels. Over those pairs, the average colour difference was 1.303 of 255. The largest mean of a pair was 1.436 of 255. The engine compared them and wrote all three-panel PNGs in 7.615 seconds. That duration excludes drawing the project images. Each result uses the last frame at or before the timestamp.

The regression in `tests/video/scene-files.spec.ts` sends non-monotone times and repeated times on both sides. At 33 milliseconds the first frame of a 30 fps film must still be on screen.

## Loudness after encoding

The original mix of ten seconds of seeded white noise measured −13.68 LUFS before encoding and −15.2 LUFS in the finished MP4. Measuring decoded AAC instead brought that export to −14.2 LUFS. The check in `tests/video/sounds.spec.ts` reads the finished MP4 with FFmpeg's `ebur128` filter. Targets of −14, −23 and −18 LUFS each passed within 0.5 LUFS, with true peak at or below −1 dB.

The five cases with sound in `tests/video/kinds.spec.ts` use the same source over three stretches. The regular, full-colour and HDR MP4s, MOV and WebM all passed the loudness and peak limits. These cases measure the finished files after the join. The two formats without sound have no loudness target.

The 32-second motion walk exposed a separate case. The first three decoded mixes measured −14.946, −14.790 and −14.648 LUFS. The limiter absorbed most of each 1 dB increase. Replaying the exact five-source order offline reproduced both initial AAC hashes. Using the measured response for the last correction brought the decoded audio to −14.2 LUFS for all five formats. True peak was −1.1 dB for MP4 and MOV, and −1.4 dB for WebM. This replay checked the audio without redrawing the pictures.

The pulse regression in `tests/video/sounds.spec.ts` exercises the limiter with a synthetic 1 kHz signal. The previous last pass measured −14.654 LUFS. The corrected pass measured −14.364 LUFS with a −1.5 dB true peak. The test reads the finished MP4.
