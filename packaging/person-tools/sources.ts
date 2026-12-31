import type { Source } from "../video-tools/sources.ts"

const LONGPIPE = "https://huggingface.co/Longpipe/longpipe/resolve/521aefefe13e238aeb8bab0916e6dfe2456bbdd1/onnx/xl/"
const PORTRAIT = "https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX/resolve/dd7167f6a8b54ff7efc29a4c988938d79866464f/onnx/"
const NPM = "https://registry.npmjs.org/"

/** The build checks the whole published packages, then takes just the runtime of the target computer. No install hooks run. */
export const SOURCES = {
  node: { url: NPM + "onnxruntime-node/-/onnxruntime-node-1.31.1.tgz", sha256: "d7a3de2b1bba92614abc74af909cc0ba4f4dd5347735418794edeb58cfef2d22" },
  common: { url: NPM + "onnxruntime-common/-/onnxruntime-common-1.31.1.tgz", sha256: "967acac0c2a22122461e526aeda07305da7289d94f276920d8a6919483f07bfc" },
  matte: { url: LONGPIPE + "matting_landscape.onnx", sha256: "9ee02f5a73df90d5b62af667eaf57ca85a4065e7fe676e845d4a28d410f56daa" },
  flow: { url: LONGPIPE + "flow_landscape.onnx", sha256: "7991f55d4d6ef48b27a47e4f647fda461598085694963b1401b7ff2e57bbea03" },
  photograph: { url: PORTRAIT + "model_fp16.onnx", sha256: "4c05930c0b6f1418d02eb1de81c46fe37638ba54f5a93adeb5c674521db10110" },
} satisfies Record<string, Source>
