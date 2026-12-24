/**
 * What the video tools are made of: every address with the SHA-256 of what was there. To exchange the speech model, an
 * encoder or anything else, change it here and raise `version.json`: a published version is never made again.
 */
export interface Source {
  readonly url: string
  readonly sha256: string
}

/** The computers that Workbench edits videos on, as Node names them. */
export type Target = "win32-x64" | "win32-arm64" | "linux-x64" | "linux-arm64"

/** One part of the archive. `SOURCES.txt` names it with its files, and the build stops at a file that no part holds. */
export interface Part {
  readonly name: string
  readonly version: string
  readonly license: string
  /** Its files in the archive. */
  readonly holds: RegExp
  /** Its licence texts in `licenses/` of this folder. ffmpeg brings its own. */
  readonly licenseTexts: readonly string[]
}

/**
 * The last build of November 2026. The builds of a month's last day stay on their host for two years, and those of the
 * other days for two weeks. 8.1 works with NVIDIA's driver 570, and 9.x asks for 610.
 */
const FFMPEG_BUILDS = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n8.1.3-1018-g945159fc5b"

export const FFMPEG: Part & { readonly variant: string, readonly addin: string, readonly copyleft: readonly string[], readonly builds: Readonly<Record<Target, Source>> } = {
  name: "ffmpeg and ffprobe, with x264, x265 and many other libraries",
  version: "n8.1.3-1018-g945159fc5b",
  license: "GNU General Public License 3, licenses/ffmpeg.txt",
  holds: /^(ffmpeg\/ff(mpeg|probe)(\.exe)?|licenses\/ffmpeg\.txt)$/,
  licenseTexts: [],
  // The names that the build scripts give the two choices behind these builds.
  variant: "gpl",
  addin: "8.1",
  // The libraries that come under a licence of the GNU project or Mozilla's, as the build scripts call them.
  copyleft: [
    "x264", "x265", "xvid", "xavs2", "davs2", "libdvdcss", "libdvdread", "libdvdnav", "rubberband", "vidstab", "frei0r", "avisynth", "fftw3", "lcms2",
    "libiconv", "fribidi", "gmp", "libudfread", "libbluray", "pulseaudio", "chromaprint", "gme", "libaribb24", "libmp3lame", "libplacebo",
    "glib", "cairo", "pango", "librsvg", "libssh", "openal", "soxr", "twolame", "vapoursynth", "libzmq", "srt",
  ],
  builds: {
    "win32-x64": { url: `${FFMPEG_BUILDS}-win64-gpl-8.1.zip`, sha256: "69f58130894c67902d03a475cc3faec8ed621118f803b32a954d430035762264" },
    "win32-arm64": { url: `${FFMPEG_BUILDS}-winarm64-gpl-8.1.zip`, sha256: "2c33782b84f6f6693a6a850a0905cfe570cc49016514c72c4c20b71ae52bfdd8" },
    "linux-x64": { url: `${FFMPEG_BUILDS}-linux64-gpl-8.1.tar.xz`, sha256: "3bd3f0fbc19de29dc1ab395ca8539cd4f202d6a95be6a7ff7a8e2ddb966f92da" },
    "linux-arm64": { url: `${FFMPEG_BUILDS}-linuxarm64-gpl-8.1.tar.xz`, sha256: "ecc3b94e08441bbb1d1ed4e1d27c6000d8f8e7069a74661db639b8228fce6fdd" },
  },
}

/** Published beside the programs with `FFMPEG_LIBRARIES`, because their licence asks for it: ffmpeg's own source, and the scripts that built it. */
export const FFMPEG_SOURCE = [
  {
    file: "ffmpeg-945159fc5ba05803b630b64bfe62ace6d50b85ad.tar.gz",
    url: "https://github.com/FFmpeg/FFmpeg/archive/945159fc5ba05803b630b64bfe62ace6d50b85ad.tar.gz",
    sha256: "5c7e577c1b820fb0f7f22354878e540cd08a025125b893e55bfc8d4dc200647a",
  },
  {
    file: "ffmpeg-build-scripts-c749f2e6531ef8ff4b83c5babe7af739d5243aa6.tar.gz",
    url: "https://github.com/FFmpeg-Builds/FFmpeg-Builds/archive/c749f2e6531ef8ff4b83c5babe7af739d5243aa6.tar.gz",
    sha256: "ab069bc6e1e6929c1693620ce5c1d183994b3695ddfecb2709af214833486f17",
  },
] as const satisfies readonly (Source & { readonly file: string })[]

/** The source of every library inside ffmpeg. The build scripts above name each version, and so does the file itself. */
export const FFMPEG_LIBRARIES = "ffmpeg-libraries-c749f2e6531ef8ff4b83c5babe7af739d5243aa6.tar.xz"

const WHISPER_BUILDS = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907"

/**
 * `files` are the program and what it loads. The archives hold many other programs too, and the one for Windows on arm64
 * also `libomp140.aarch64.dll`, which Microsoft lets nobody pass on.
 */
export const WHISPER: Part & { readonly builds: Readonly<Record<Target, Source & { readonly files: RegExp }>> } = {
  name: "whisper-cli of whisper.cpp",
  version: "1.9.6, build b5907",
  license: "MIT, licenses/whisper.cpp.txt",
  holds: /^(whisper\/(whisper-cli(\.exe)?|whisper\.dll|ggml[\w.-]*\.dll|lib(whisper|ggml)[\w.-]*)|licenses\/whisper\.cpp\.txt)$/,
  licenseTexts: ["whisper.cpp.txt"],
  builds: {
    "win32-x64": { url: `${WHISPER_BUILDS}/whisper-bin-x64.zip`, sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b", files: /^(whisper-cli\.exe|whisper\.dll|ggml.*\.dll)$/ },
    "win32-arm64": { url: `${WHISPER_BUILDS}/whisper-bin-win-cpu-arm64.zip`, sha256: "4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd", files: /^(whisper-cli\.exe|whisper\.dll|ggml.*\.dll)$/ },
    "linux-x64": { url: `${WHISPER_BUILDS}/whisper-bin-ubuntu-x64.tar.gz`, sha256: "a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd", files: /^(whisper-cli|libwhisper\.so\.1|libggml(-base)?\.so\.1|libggml-cpu.*\.so)$/ },
    "linux-arm64": { url: `${WHISPER_BUILDS}/whisper-bin-ubuntu-arm64.tar.gz`, sha256: "da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef", files: /^(whisper-cli|libwhisper\.so\.1|libggml(-base)?\.so\.1|libggml-cpu.*\.so)$/ },
  },
}

/**
 * whisper-cli for Windows on arm64 needs an OpenMP runtime under the name `file`. Microsoft's own build of it stands among
 * the files that Visual Studio's terms keep for tests (`debug_nonredist`), so LLVM's build takes its place. It has every
 * function of Microsoft's, by the same names. `inside` is where it stands in LLVM's archive.
 */
export const OPENMP_RUNTIME: Part & { readonly builds: Readonly<Partial<Record<Target, Source & { readonly inside: string, readonly file: string }>>> } = {
  name: "OpenMP runtime of LLVM, there called libomp.dll",
  version: "23.1.8",
  license: "Apache License 2.0 with LLVM Exceptions, licenses/llvm-openmp.txt",
  holds: /^(whisper\/libomp140\.aarch64\.dll|licenses\/llvm-openmp\.txt)$/,
  licenseTexts: ["llvm-openmp.txt"],
  builds: {
    "win32-arm64": {
      url: "https://github.com/llvm/llvm-project/releases/download/llvmorg-23.1.8/clang%2Bllvm-23.1.8-aarch64-pc-windows-msvc.tar.zst",
      sha256: "02537cf4e3c6b1f91ab8f7497f5a564ca63095975ced84002b349d4210179eb7",
      inside: "clang+llvm-23.1.8-aarch64-pc-windows-msvc/bin/libomp.dll",
      file: "libomp140.aarch64.dll",
    },
  },
}

/**
 * whisper-cli needs them, and a new Windows has none of them. They come from the Visual Studio of the computer that makes
 * the tools. Its list of files that may travel beside a program names the whole of `VC\Redist` except `debug_nonredist`:
 * https://learn.microsoft.com/visualstudio/releases/2026/redistribution. `folder` is the one that keeps the file there.
 */
export const MICROSOFT_RUNTIME: Part & { readonly publisher: string, readonly files: Readonly<Record<Target, readonly { readonly folder: string, readonly file: string }[]>> } = {
  name: "Microsoft Visual C++ runtime",
  version: "of Visual Studio 2022 or later",
  license: "Microsoft Software License Terms, licenses/microsoft-visual-cpp-runtime.rtf. Passed on as distributable code of Visual Studio",
  holds: /^(whisper\/(msvcp140|vcruntime140(_1)?|vcomp140)\.dll|licenses\/microsoft-visual-cpp-runtime\.rtf)$/,
  licenseTexts: ["microsoft-visual-cpp-runtime.rtf"],
  publisher: "Microsoft Corporation",
  files: {
    "win32-x64": [
      { folder: "CRT", file: "msvcp140.dll" }, { folder: "CRT", file: "vcruntime140.dll" }, { folder: "CRT", file: "vcruntime140_1.dll" },
      { folder: "OpenMP", file: "vcomp140.dll" },
    ],
    "win32-arm64": [{ folder: "CRT", file: "msvcp140.dll" }, { folder: "CRT", file: "vcruntime140.dll" }],
    "linux-x64": [],
    "linux-arm64": [],
  },
}

/** `wordTimes` is what whisper-cli calls the parts of this model that know when a word is said (`-dtw`). */
export const SPEECH_MODEL: Part & Source & { readonly file: string, readonly wordTimes: string } = {
  name: "Whisper small, made smaller (q8_0)",
  version: "of ggerganov/whisper.cpp at 5359861c739e955e79d9a303bcbc70fb988958b1",
  license: "MIT, licenses/whisper-model.txt",
  holds: /^(models\/ggml-small-q8_0\.bin|licenses\/whisper-model\.txt)$/,
  licenseTexts: ["whisper-model.txt"],
  file: "ggml-small-q8_0.bin",
  wordTimes: "small",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q8_0.bin",
  sha256: "49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f",
}

export const VOICE_DETECTION: Part & Source & { readonly file: string } = {
  name: "Silero VAD",
  version: "6.2.0",
  license: "MIT, licenses/silero-vad.txt",
  holds: /^(models\/ggml-silero-v6\.2\.0\.bin|licenses\/silero-vad\.txt)$/,
  licenseTexts: ["silero-vad.txt"],
  file: "ggml-silero-v6.2.0.bin",
  url: "https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin",
  sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
}

/** The recording to practise on, in this folder. */
export const SAMPLE: Part & { readonly file: string, readonly sha256: string } = {
  name: "The recording to practise on, and what the tools heard in it",
  version: "recorded for Workbench by its maker",
  license: "Apache License 2.0, as Workbench, licenses/workbench.txt",
  holds: /^sample\/(sample\.mp4|heard\.json|levels)$/,
  licenseTexts: [],
  file: "sample.mp4",
  sha256: "9cd1b519d5ca35dcd79fe3cb8c3d0bb3e542da334e8b42e0249b0a6edcec62e8",
}

/** What the build itself writes, and the licence of Workbench, from the repository's root. */
export const WORKBENCH: Part = {
  name: "Workbench's own notes about this archive",
  version: "that of the archive",
  license: "Apache License 2.0, licenses/workbench.txt",
  holds: /^(parts\.json|SOURCES\.txt|licenses\/workbench\.txt)$/,
  licenseTexts: [],
}
