# Third-Party Notices

Workbench is licensed under the Apache License 2.0 (see `LICENSE`). This repository also holds work of others, listed here with the terms it comes under. The Apache License 2.0 does not cover it.

## Fonts

The app ships these fonts in `apps/desktop/src/renderer/fonts/`. Their licenses are in `packaging/resources/licenses/` and are installed beside every packaged Workbench.

| Font | Files | Copyright | License |
| --- | --- | --- | --- |
| Barlow Semi Condensed | `barlow-semi-condensed-500.woff2`, `barlow-semi-condensed-600.woff2` | Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow) | SIL Open Font License 1.1, `packaging/resources/licenses/barlow-semi-condensed-OFL.txt` |
| JetBrains Mono | `jetbrains-mono-400.woff2`, `jetbrains-mono-500.woff2` | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) | SIL Open Font License 1.1, `packaging/resources/licenses/jetbrains-mono-OFL.txt` |

## The voice model

The app holds this model in `packages/video-engine/src/voice-model.ts`, compressed and otherwise unchanged. It tells a voice from noise when a sound is cleaned. Its license is in `packaging/resources/licenses/` and is installed beside every packaged Workbench.

| Work | File | Copyright | License |
| --- | --- | --- | --- |
| RNNoise's own model | `std.rnnn` of [arnndn-models](https://github.com/richardpl/arnndn-models), which took it from [RNNoise](https://github.com/xiph/rnnoise) | Copyright (c) 2017 Mozilla, 2007-2017 Jean-Marc Valin, 2005-2017 Xiph.Org Foundation, 2003-2004 Mark Borgerding | BSD 3-Clause, `packaging/resources/licenses/rnnoise-BSD-3-Clause.txt` |

## Changing the speed and pitch of sound

The video engine bundles `signalsmith-stretch` 1.3.2, the JavaScript and WebAssembly release of [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch.git). The app installs the notices beside Workbench in `licenses/`.

| Work | Copyright | License in `packaging/resources/licenses/` |
| --- | --- | --- |
| Signalsmith Stretch | Copyright (c) 2022 Geraint Luff / Signalsmith Audio Ltd. | MIT, `signalsmith-stretch-MIT.txt` |
| Signalsmith DSP | Copyright (c) 2021 Geraint Luff / Signalsmith Audio Ltd. | MIT, `signalsmith-dsp-MIT.txt` |
| Signalsmith Linear | Copyright (c) 2025 Signalsmith Audio | MIT, `signalsmith-linear-MIT.txt` |

## The approved mock

`.impeccable/mocks/approved/workbench/index.html` is one built page. It bundles the fonts and libraries below; their own license comments stay in the page.

| Work | Version | Copyright | License |
| --- | --- | --- | --- |
| Barlow Semi Condensed | 500 and 600 | Copyright 2017 The Barlow Project Authors | SIL Open Font License 1.1 |
| JetBrains Mono | 400 and 500 | Copyright 2020 The JetBrains Mono Project Authors | SIL Open Font License 1.1 |
| Geist (`@fontsource-variable/geist`) | 5.3.1 | Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font) | SIL Open Font License 1.1 |
| React, React DOM | 19.3.1 | Copyright (c) Meta Platforms, Inc. and affiliates | MIT |
| scheduler | 0.28.0 | Copyright (c) Meta Platforms, Inc. and affiliates | MIT |
| Lucide icons (`lucide-react`) | 0.545.0 and 1.56.0 | Copyright (c) Lucide Contributors; the portions from Feather Copyright (c) Cole Bemis | ISC; the Feather portions MIT |
| Tailwind CSS | 4.3.5 | Copyright (c) Tailwind Labs, Inc. | MIT |

The SIL Open Font License 1.1 is in `packaging/resources/licenses/`. The MIT and ISC licenses read:

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

```text
ISC License

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## The video tools

Workbench downloads these programs and models when the member installs video editing, and starts them as programs of their own. No package of Workbench holds them. They are published as the release `video-tools-<version>` of this repository. `packaging/video-tools/sources.ts` names the address and SHA-256 of everything that is downloaded for them, and `SOURCES.txt` in each archive names every file in it with its version, address and license. The license texts stand in the archive's `licenses/`.

| Work | Version | Copyright | License |
| --- | --- | --- | --- |
| ffmpeg and ffprobe, built by [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds) (`win64-gpl`, `winarm64-gpl`, `linux64-gpl`, `linuxarm64-gpl`) | n8.1.3-1018-g945159fc5b | The FFmpeg developers, and the authors of the libraries inside | GNU General Public License 3, `licenses/ffmpeg.txt` |
| x264, inside ffmpeg | 0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee | The x264 project | GNU General Public License 2 or later |
| whisper.cpp with ggml: `whisper-cli` and its libraries | 1.9.6, build b5907 | Copyright (c) 2023-2026 The ggml authors | MIT, `licenses/whisper.cpp.txt` |
| Whisper small, the speech model, packed as q8_0 (`ggml-small-q8_0.bin`) | `ggerganov/whisper.cpp` on Hugging Face at 5359861c739e955e79d9a303bcbc70fb988958b1 | Copyright (c) 2022 OpenAI | MIT, `licenses/whisper-model.txt` |
| Silero VAD, the voice detection (`ggml-silero-v6.2.0.bin`) | 6.2.0 | Copyright (c) 2020-present Silero Team | MIT, `licenses/silero-vad.txt` |
| Microsoft Visual C++ runtime, Windows only: `msvcp140.dll`, `vcruntime140.dll`, on x64 also `vcruntime140_1.dll` and `vcomp140.dll` | Of the Visual Studio that made the archive, 2022 or later | Microsoft Corporation | Microsoft Software License Terms, `licenses/microsoft-visual-cpp-runtime.rtf`. Passed on as distributable code of Visual Studio, whose [list](https://learn.microsoft.com/visualstudio/releases/2026/redistribution) names `VC\Redist` without `debug_nonredist` |
| LLVM OpenMP runtime, Windows on arm64 only: `libomp140.aarch64.dll`, which is `libomp.dll` of LLVM's own release under the name that `whisper-cli` asks for | 23.1.8 | The LLVM project, and Copyright (c) 1997-2019 Intel Corporation | Apache License 2.0 with LLVM Exceptions, `licenses/llvm-openmp.txt` |

**The copyleft parts of ffmpeg.** The build is made with `--enable-gpl --enable-version3`, so the whole of both programs comes under the GNU General Public License 3. Some libraries stand only in the build for one kind of computer.

| License | Libraries inside |
| --- | --- |
| GNU GPL 2 or later | x264, x265, Xvid, xavs2, davs2, libdvdcss, libdvdread, libdvdnav, Rubber Band, FFTW, and the interfaces to frei0r and AviSynth |
| GNU GPL 3 or later | Two parts of Little CMS: `fast_float` and `threaded` |
| GNU LGPL 3 | GMP, aribb24 |
| GNU LGPL 2 or 2.1, or later | libiconv, FriBidi, libudfread, libbluray, PulseAudio's client, parts of Chromaprint, Game Music Emu, LAME, libplacebo, GLib, Cairo, Pango, librsvg, libssh, OpenAL Soft, SoX Resampler, TwoLAME, vid.stab, VapourSynth's interface |
| Mozilla Public License 2.0 | ZeroMQ, SRT, and some of librsvg's own dependencies |

The other libraries come under permissive terms. `ffmpeg -buildconf` lists what a build holds.

**Source code.** The same release holds the source code of all of it, the permissive libraries included, at the versions that FFmpeg-Builds' scripts pin and fetched by those scripts' own steps:

- `ffmpeg-945159fc5ba05803b630b64bfe62ace6d50b85ad.tar.gz`: ffmpeg.
- `ffmpeg-build-scripts-c749f2e6531ef8ff4b83c5babe7af739d5243aa6.tar.gz`: the scripts, with their patches.
- `ffmpeg-libraries-c749f2e6531ef8ff4b83c5babe7af739d5243aa6.tar.xz`: a folder for each library, with its license. `README.txt` in it names every address and version.

**libgomp.** On Linux `whisper-cli` uses GCC's OpenMP runtime, `libgomp.so.1`, under the GNU General Public License 3 with the GCC Runtime Library Exception. The archives for Linux don't hold it: the deb and rpm packages of Workbench name it as a dependency, and it comes from the member's own system. The Windows build of ffmpeg for x64 has it built in.

**The sample.** `packaging/video-tools/sample.mp4`, which the archive holds too, was recorded for Workbench by its maker and comes under the Apache License 2.0, as Workbench.

## Cutting out a person

Workbench offers the clip tools as an optional download. Photographs use the same runtime and a separate model. `packaging/person-tools/sources.ts` records the sources and exact file digests. The clip archive includes the texts under `packaging/person-tools/licenses/`, including the photograph model's license.

| Work | Publisher or copyright | Notices in the archive |
| --- | --- | --- |
| [Longpipe XL](https://huggingface.co/Longpipe/longpipe/tree/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/xl) matting and motion models | Copyright (c) 2026 Sam Bhattacharyya | MIT, `licenses/weights.txt` and `licenses/longpipe.txt` |
| [BiRefNet portrait](https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX/tree/dd7167f6a8b54ff7efc29a4c988938d79866464f/onnx) in half precision | Copyright (c) 2024 ZhengPeng | MIT, `licenses/photograph.txt` |
| ONNX Runtime, `onnxruntime-node` and `onnxruntime-common` 1.31.1 | Copyright (c) Microsoft Corporation | MIT, `licenses/runtime.txt` and dependencies in `licenses/third-party.txt` |
| DirectML and the DirectX shader compiler on Windows | Microsoft and the respective contributors | `licenses/directml.txt` and `licenses/dxcompiler.txt` |

## Publisher files kept as test data

`tests/fixtures/publishers/` holds files exactly as their publishers served them, so the tests can check Workbench against what the publishers really send. They are kept byte for byte (`.gitattributes` marks them `-text`), are not part of Workbench, and remain their publishers' work under the publishers' own terms.

| File | Publisher |
| --- | --- |
| `claude-code-2.1.352-manifest.json`, `claude-code-2.1.352-manifest.json.sig` | Anthropic, PBC |
| `codex-0.179.0-install.sh`, `codex-0.179.0-release.json` | OpenAI |
| `treg-protected-resource.json` | Treg |
