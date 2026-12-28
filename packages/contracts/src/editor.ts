import { z } from "zod"

import { fileUseSchema, lineUpSchema, localFileSchema, localPictureSchema, localRecordingSchema } from "./editor-files.ts"
import { bytes, fingerprint, milliseconds } from "./editor-values.ts"
import { EDITOR_LINK_VERSION, MEDIA_SCHEME, PROGRAM_PORT, STRETCH_PORT } from "./editor-wire.ts"

/**
 * The link between Benevox's page and Workbench, version 1. Benevox keeps the same schemas in
 * `src/clients/web/lib/editor/workbench/editor-link-contract.ts`, and one file of examples, `editor-link-v1.json`, holds
 * both together. Whoever changes one changes the other. What one side doesn't know yet is left out, never refused.
 */

/** What this Workbench can do for the page. The page offers a tool only when its ability is named. */
export const ABILITIES = ["tools", "update", "recordings", "words", "exports", "files", "camera", "voice", "mix", "moments", "parts", "agents", "programs", "looks"] as const
export type Ability = (typeof ABILITIES)[number]

const frame = z.int().nonnegative()
/** Names what was heard in one sound of a recording: its fingerprint, the number of the sound, and the language or "auto". */
export const TRANSCRIPTION_KEY = /^([0-9a-f]{64}):(\d{1,3}):(auto|[a-z]{2,3})$/
const transcriptionKey = z.string().regex(TRANSCRIPTION_KEY)
/** How strongly a voice is cleaned. */
export const cleaningStrengthSchema = z.enum(["Light", "Medium", "Strong"])
export type CleaningStrength = z.infer<typeof cleaningStrengthSchema>
const nothing = z.object({})
const done = z.null()
/** What a part of a finished video shows or plays, as SHA-256. */
const partKey = z.string().regex(/^[0-9a-f]{64}$/)
/** How many seconds of the video changed since the last export of its size, as the page found out: 0 when only the sound did, and null when that isn't said. */
const changedSeconds = z.int().nonnegative().nullable().optional()

/** The video tools, as a page of the product hears of them. */
export const pageToolsSchema = z.object({
  status: z.enum(["NotInstalled", "Downloading", "Checking", "Installed", "NoRoom", "Failed"]),
  /** The version on this computer. */
  installed: z.string().min(1).nullable(),
  /** The version that this Workbench downloads. */
  offered: z.string().min(1),
  downloadBytes: bytes,
  installedBytes: bytes,
  downloadedBytes: bytes,
  missingBytes: bytes,
})
export type PageTools = z.infer<typeof pageToolsSchema>

/** The same for Workbench's own Settings, which show the finished parts of videos too. No page hears of those. */
export const toolsStateSchema = pageToolsSchema.extend({
  /** What they take, and how much they may take at most. Missing while nobody knows, and while there are neither tools nor parts. */
  finishedParts: z.object({ bytes, limitBytes: bytes }).optional(),
})
export type ToolsState = z.infer<typeof toolsStateSchema>

/** Its times are the quiet points beside it, so a cut of whole words starts and ends in the quiet. */
export const heardWordSchema = z.object({ text: z.string().min(1), startMs: milliseconds, endMs: milliseconds, sentence: z.int().nonnegative() })
export type HeardWord = z.infer<typeof heardWordSchema>

/** One stretch of a recording as it was written down. */
export const heardPartSchema = z.object({
  part: z.int().nonnegative(),
  fromMs: milliseconds,
  toMs: milliseconds,
  language: z.string().min(1),
  words: z.array(heardWordSchema),
  pauses: z.array(z.object({ startMs: milliseconds, endMs: milliseconds })),
  isLast: z.boolean(),
})
export type HeardPart = z.infer<typeof heardPartSchema>

/** One sound track of a recording that is written down in one language. */
export const transcriptionSchema = z.object({
  key: transcriptionKey,
  writtenMs: milliseconds,
  lengthMs: milliseconds,
  /** False once it is done or stopped. */
  isWriting: z.boolean(),
})
export type Transcription = z.infer<typeof transcriptionSchema>

/** One sound of a recording that is cleaned in one strength. */
export const voiceStateSchema = z.object({
  /** The recording's fingerprint, the number of the sound, and the strength. */
  key: z.string().regex(/^[0-9a-f]{64}:\d{1,3}:(Light|Medium|Strong)$/),
  percent: z.int().min(0).max(100),
  isDone: z.boolean(),
  /** Also while it waits for its turn. Neither running nor done: it was stopped, or it couldn't be done. */
  isRunning: z.boolean(),
})
export type VoiceState = z.infer<typeof voiceStateSchema>

/** A folder of the computer. The page gets its name, never its path. */
export const exportFolderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  freeBytes: bytes,
  canSave: z.boolean(),
  takenNames: z.array(z.string()),
  /** Seconds of film that one second of the last export here made. */
  speed: z.number().positive().nullable(),
})
export type ExportFolder = z.infer<typeof exportFolderSchema>

export const exportSizeSchema = z.enum(["AsRecorded", "Hd1080", "Hd1440", "Uhd4k"])
export type ExportSize = z.infer<typeof exportSizeSchema>

/** Twice what the largest picture that YouTube takes needs. */
const MOST_BITS_PER_SECOND = 500_000_000

/** The most letters that the name of a file gets which Workbench writes. */
export const FILE_NAME_LENGTH = 120
const REFUSED_LETTERS = /[\\/:*?"<>|]/
/** Windows keeps these for devices, also with an ending behind them. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i
/** Below the space, in every system's file names, stands nothing that a person typed. */
const hasControlLetters = (name: string) => [...name].some(letter => (letter.codePointAt(0) ?? 0) < 0x20)

/** A video's name without folder and ending. The page checks it too, for the words it shows. */
export const fileNameSchema = z.string().min(1).max(FILE_NAME_LENGTH).refine(
  name => !REFUSED_LETTERS.test(name) && !hasControlLetters(name) && !RESERVED_NAMES.test(name) && !/^[. ]|[. ]$/.test(name),
  "This name can't be a file's name",
)

/** How loud a sound is over the film's time: straight between two points, level before the first and after the last. Two at one moment are a jump. */
const loudnessLineSchema = z.array(z.tuple([z.number(), z.number().nonnegative()])).min(1)

/** One sound of one file, in the film from `atMs` on for `endMs - startMs`. At `atMs` the file stands at `startMs`. */
const orderedSoundSchema = z.object({
  /** The file's id, whatever kind it is. */
  recording: z.uuid(),
  track: z.int().nonnegative(),
  startMs: milliseconds,
  endMs: milliseconds,
  atMs: milliseconds,
  /** The voice in this sound was cleaned so strongly. */
  cleaned: cleaningStrengthSchema.optional(),
  /** Comes with a voice that is still being cleaned: nobody knows yet how loud it will be, so its lines go by this, how loud it was recorded. */
  recordedLufs: z.number().optional(),
  /** How many parts in a million the file's clock runs faster than the film's. */
  clockPpm: z.number().optional(),
  /** Every line counts, all multiplied. Without them the sound comes in and goes out over 10 ms. */
  lines: z.array(loudnessLineSchema).optional(),
})

/** One stretch of the film that is drawn and encoded in one go, always from a whole picture on. */
const orderedStretchSchema = z.object({
  /** The film's pictures that it gives. */
  fromFrame: frame,
  toFrame: frame,
  /** What it shows: SHA-256 of everything that decides its picture. Workbench keeps it by that. Without it it is drawn, kept nowhere and asked for by the event `stretch`, as an older page expects. */
  key: partKey.optional(),
  /** How many pictures are drawn for it, with those that may be left out where a run of the recording ends. */
  frames: z.int().positive().optional(),
  /** The same pictures as they lie in this file. Workbench may take them from there. */
  copied: z.object({ recording: z.uuid(), fromPicture: frame }).optional(),
})

export const exportOrderSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  fileName: fileNameSchema,
  /** The id of an `ExportFolder`. */
  folder: z.string().min(1),
  whenTaken: z.enum(["KeepBoth", "Replace"]),
  size: exportSizeSchema,
  width: z.int().positive(),
  height: z.int().positive(),
  frameRate: z.number().positive(),
  /** Whoever encodes, on the video chip or not, gives a second of the film this much. */
  bitsPerSecond: z.int().positive().max(MOST_BITS_PER_SECOND),
  filmVersion: z.int().nonnegative(),
  frames: z.int().positive(),
  stretches: z.array(orderedStretchSchema).min(1),
  sound: z.array(orderedSoundSchema),
  /** How much louder the whole film gets, and what the finished file has to measure. Without it the sounds are only put together. */
  loudness: z.object({ liftDb: z.number(), lufs: z.number(), peakDb: z.number() }).optional(),
  /** Everything that the film shows or plays, by the files' ids. */
  files: z.array(z.uuid()).optional(),
  lines: z.array(z.object({ startMs: milliseconds, endMs: milliseconds, text: z.string().min(1) })),
  changedSeconds,
})
export type ExportOrder = z.infer<typeof exportOrderSchema>

/** An export whose stretches have no keys stands here once all its pictures are made. The page tells by it that only the sound is missing, and says when that waits for a clean voice. Of the others `waitsFor` says it. */
export const PICTURES_DONE_PERCENT = 90

export const videoExportSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  fileName: z.string().min(1),
  folder: z.string().min(1),
  size: exportSizeSchema,
  status: z.enum(["Waiting", "Running", "Completed", "Failed", "Cancelled"]),
  percentDone: z.number().min(0).max(100),
  secondsLeft: z.int().nonnegative().nullable(),
  tookSeconds: z.int().nonnegative().nullable(),
  sizeBytes: bytes,
  missingBytes: bytes.nullable(),
  failure: z.enum(["DiskFull", "FolderRefused"]).nullable(),
  startedAtUtc: z.iso.datetime(),
  filmVersion: z.int().nonnegative(),
  whoAsked: z.enum(["Person", "Agent"]),
  /** Studio knows of it. */
  isReported: z.boolean(),
  /** The founder looked at how it ended. */
  isSeen: z.boolean(),
  /** As ordered. */
  changedSeconds,
  /** How many seconds of its picture were drawn for it, once it is done. */
  madeSeconds: z.number().nonnegative().optional(),
  /** All its pictures are done, and a voice is still being cleaned. */
  waitsFor: z.literal("Voice").nullable().optional(),
  /** The file came out wrong, so it is made once more. */
  isMadeAgain: z.boolean().optional(),
  /** It came out wrong twice. Comes with the status Failed and no failure, because an older page knows no other. */
  cameOutWrong: z.boolean().optional(),
})
export type VideoExport = z.infer<typeof videoExportSchema>

export const helloSchema = z.object({
  version: z.literal(EDITOR_LINK_VERSION),
  /** A newer Workbench may name one that this side doesn't know. */
  abilities: z.array(z.string().min(1)),
  /** The version of Workbench. */
  workbench: z.string().min(1),
  /** This Workbench's own random id, which says who holds a project. */
  place: z.uuid(),
  /** Where the page reads the files that the founder added. Another one for every page. */
  media: z.string().regex(new RegExp(`^${MEDIA_SCHEME}://[0-9a-f]{32}$`)),
  /** Null exactly when this Workbench offers no video tools, so the ability "tools" isn't named either. */
  tools: pageToolsSchema.nullable(),
}).refine(({ abilities, tools }) => abilities.includes("tools" satisfies Ability) === (tools !== null), "The state of the video tools and their ability come together")
export type Hello = z.infer<typeof helloSchema>

/** How many files may be asked for that were used before. */
const MOST_USED_BEFORE = 200

/** How many moments of a film an agent sees at once. */
export const MOST_MOMENTS = 10
/** Why an agent gets no picture: the project was closed meanwhile, a file isn't where it was, or this computer couldn't draw it. */
/** `Gone`: the look, or the piece of it, isn't there any more. `OnItsWay`: its file hasn't arrived on this computer. `NothingToSee`: it is a sound. Only a look at a look answers these three. */
const lookFailureSchema = z.enum(["NotOpen", "FileMissing", "CantDraw", "Gone", "OnItsWay", "NothingToSee"])

/** An agent of the founder's in a tab of the console. */
export const agentTabSchema = z.object({
  /** One start of an agent in a tab. Another start there is another id. */
  id: z.uuid(),
  /** "Claude Code", "Codex", or one that a later Workbench knows. */
  agent: z.string().min(1).max(40),
  /** The tab's place in the console, from 1. */
  number: z.int().positive(),
  /** `Waiting`: it asks the founder something. `Unknown`: it never says what it does. */
  state: z.enum(["Ready", "Working", "Waiting", "Unknown"]),
  /** Somebody typed something in its line and didn't send it. */
  hasUnsentText: z.boolean(),
  worksOn: z.object({ projectId: z.uuid(), runId: z.uuid() }).nullable(),
  /** The look that it works on. */
  worksOnLook: z.object({ lookId: z.uuid(), runId: z.uuid() }).nullable().optional(),
})
export type AgentTab = z.infer<typeof agentTabSchema>

/** `tabId` is the one that a request for the project, or for the looks, goes to. Null without any, and with several of which none was chosen. */
const agentTabsSchema = z.object({ tabs: z.array(agentTabSchema), tabId: z.uuid().nullable() })
export type AgentTabs = z.infer<typeof agentTabsSchema>

/** Control characters, every line break, and the signs that turn the direction of text. */
const NOT_PLAIN = /[\p{Cc}\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u
/** What begins a command of an agent, a line for its shell, a note to itself or the name of a file. */
const COMMAND = /^[/!#@]/
/** One line that a founder could have typed to an agent. */
export const requestWordsSchema = z.string().min(1).max(900).refine(words => !NOT_PLAIN.test(words), "Not one plain line").refine(words => !COMMAND.test(words), "A command of an agent")

/** What a request to an agent is about: an opened project, or the page of the organisation's looks. */
export type AskedAbout = { readonly projectId: string } | { readonly page: "Looks" }
const about = <Shape extends z.ZodRawShape>(more: Shape) => z.union([z.object({ projectId: z.uuid(), ...more }), z.object({ page: z.literal("Looks"), ...more })])

/** `UnsentText`: the founder's own text stands in the line. `NotStarted`: the words stand there, and the agent didn't begin. */
const sendOutcomeSchema = z.enum(["Sent", "Busy", "UnsentText", "Gone", "NotStarted"])
export type SendOutcome = z.infer<typeof sendOutcomeSchema>

const startableAgentSchema = z.enum(["Claude Code", "Codex"])
export type StartableAgent = z.infer<typeof startableAgentSchema>
/** Either the tab, or the sentence with which Workbench refuses the start. */
const startAnswerSchema = z.object({ tabId: z.uuid().nullable(), refusal: z.string().min(1).nullable() })
export type StartAnswer = z.infer<typeof startAnswerSchema>

/** The most letters that an agent's own words about a failure may have. */
export const MOST_SAID = 200

/** What the window reads in the terminal of an agent. No page hears of it, and nothing that stands in the line is in it. */
export const agentStateSchema = z.strictObject({
  terminal: z.uuid(),
  /** Null until the agent says it. */
  activity: z.enum(["working", "waiting", "resting", "failed"]).nullable(),
  /** The agent's own words about a failure. */
  says: z.string().min(1).max(MOST_SAID).nullable(),
  /** It works and gets nowhere: it waits for the network. */
  isOffline: z.boolean(),
  /** False for an agent that neither said what it does nor asked whether anybody listens. */
  speaks: z.boolean(),
  /** What the line holds in which the agent takes its next message. `Unread`: the screen shows no such line. */
  line: z.enum(["Empty", "Text", "Unread"]),
  /** How many letters stand there, blanks left out. */
  letters: z.int().nonnegative(),
  /** The agent takes pasted text in one piece. */
  takesPaste: z.boolean(),
})
export type AgentState = Omit<z.infer<typeof agentStateSchema>, "terminal">

/** The longest document of a page in which programs run. The programs themselves come over its port. */
const MOST_PROGRAM_PAGE_LETTERS = 40_000

interface QuestionShape {
  readonly ability: Ability | undefined
  /** Answered only while the founder has just pressed something on the page. */
  readonly byPress?: true
  readonly with: z.ZodType
  readonly value: z.ZodType
}

const oneExport = { ability: "exports", with: z.object({ id: z.uuid() }), value: videoExportSchema } as const
const stretch = { exportId: z.uuid(), index: z.int().nonnegative() }
const oneStretch = { ability: "exports", with: z.object(stretch), value: done } as const
const spoken = z.object({ id: z.uuid(), track: z.int().nonnegative(), language: z.string().min(2).max(35) })
const oneVoice = { ability: "voice", with: z.object({ id: z.uuid(), track: z.int().nonnegative(), strength: cleaningStrengthSchema }), value: voiceStateSchema } as const

/** Every question of version 1: the ability it belongs to, what comes with it, and what a good answer holds. */
export const EDITOR_QUESTIONS = {
  "hello": { ability: undefined, with: nothing, value: helloSchema },
  "tools.install": { ability: "tools", with: nothing, value: pageToolsSchema },
  "tools.stop": { ability: "tools", with: nothing, value: pageToolsSchema },
  "workbench.update": { ability: "update", with: nothing, value: z.object({ isUpdating: z.boolean() }) },
  "recordings.pick": { ability: "recordings", with: nothing, value: z.object({ files: z.array(localRecordingSchema) }) },
  /** What is said in the sample comes with it, so nobody waits for its words. */
  "recordings.sample": { ability: "recordings", with: nothing, value: z.object({ file: localRecordingSchema, heard: z.array(heardPartSchema).min(1) }) },
  "recordings.here": {
    ability: "recordings", with: z.object({ fingerprints: z.array(fingerprint) }),
    value: z.record(fingerprint, z.object({
      id: z.uuid(),
      isMissing: z.boolean(),
      /** Comes with a picture that is missing because another one lies in its place now. A page from before takes the picture as missing. */
      became: localPictureSchema.optional(),
    })),
  },
  "recordings.find": { ability: "recordings", with: z.object({ fingerprint, lengthMs: milliseconds }), value: localRecordingSchema },
  "copies.prepare": { ability: "recordings", with: z.object({ id: z.uuid(), kind: z.enum(["Play", "Full"]), atMs: milliseconds }), value: z.object({ partMs: z.int().positive() }) },
  /** Nobody watches a copy any more, so no more of it is made. The parts that are there stay. */
  "copies.stop": { ability: "recordings", with: z.object({ id: z.uuid(), kind: z.enum(["Play", "Full"]) }), value: done },
  /** Opens the computer's own window. No file when it was closed. */
  "files.pick": { ability: "files", with: z.object({ for: fileUseSchema }), value: z.object({ files: z.array(localFileSchema) }) },
  /** The same for a file that is not where it was. Only the same one is taken. */
  "files.find": { ability: "files", with: z.object({ fingerprint, for: fileUseSchema }), value: localFileSchema },
  /** Remembers that it was used now. */
  "files.used": { ability: "files", with: z.object({ id: z.uuid(), for: fileUseSchema }), value: done },
  /** The last used first, and only those that are still there. */
  "files.usedBefore": { ability: "files", with: z.object({ for: z.array(fileUseSchema).min(1), atMost: z.int().positive().max(MOST_USED_BEFORE) }), value: z.object({ files: z.array(localFileSchema) }) },
  /** Listens for the same sound in both files, first in the sound of the recording that is named. Stopped before that is found, it is "Closed". */
  "camera.lineUp": { ability: "camera", with: z.object({ recording: z.uuid(), track: z.int().nonnegative(), camera: z.uuid() }), value: lineUpSchema },
  "camera.stop": { ability: "camera", with: z.object({ camera: z.uuid() }), value: done },
  /** Begins, goes on, or says that it is done. The voice is then read under the address `voice`. */
  "voice.clean": oneVoice,
  /** Nobody wants it any more. It goes on for as long as an export waits for it. */
  "voice.stop": oneVoice,
  /** Every picture that an agent asked for was sent to the address `look`, in the order asked. `atMs` is when each stands in the film: a moment after the end gets the last picture. */
  "look.done": { ability: "moments", with: z.object({ request: z.uuid(), moments: z.array(z.object({ atMs: milliseconds, isAfterTheEnd: z.boolean() })).min(1).max(MOST_MOMENTS) }), value: done },
  "look.failed": { ability: "moments", with: z.object({ request: z.uuid(), why: lookFailureSchema, fileName: z.string().min(1).nullable() }), value: done },
  "words.write": { ability: "words", with: spoken, value: transcriptionSchema },
  "words.stop": { ability: "words", with: spoken, value: transcriptionSchema },
  /** Minus one asks for every part. */
  "words.read": { ability: "words", with: z.object({ key: transcriptionKey, afterPart: z.int().min(-1) }), value: z.array(heardPartSchema) },
  "folder.usual": { ability: "exports", with: nothing, value: exportFolderSchema },
  "folder.choose": { ability: "exports", with: nothing, value: exportFolderSchema },
  "exports.start": { ability: "exports", with: exportOrderSchema, value: videoExportSchema },
  "exports.cancel": oneExport,
  "exports.show": oneExport,
  "exports.play": oneExport,
  "exports.seen": oneExport,
  "exports.reported": oneExport,
  "exports.list": { ability: "exports", with: nothing, value: z.array(videoExportSchema) },
  /** Asks for a port into the engine, for the whole pictures of a stretch. It comes to the page's window as `stretchPortSchema` says. */
  "stretches.port": oneStretch,
  /** With `isMakeshift` a still picture stands in it for a program that this computer couldn't draw: it is used in this file, and not kept. */
  "stretches.done": { ability: "exports", with: z.object({ ...stretch, isMakeshift: z.boolean().optional() }), value: done },
  /** The page can't draw or encode it. Workbench asks once more, for whole pictures, and then gives up. */
  "stretches.failed": oneStretch,
  /** How long an export would take, how large its file gets, and what room it needs in the folder. What of kept parts can give way there counts as free. */
  "exports.estimate": {
    ability: "parts", with: exportOrderSchema.omit({ id: true, fileName: true, whenTaken: true, filmVersion: true, lines: true }).extend({ lastExport: z.uuid().nullable() }),
    value: z.object({
      seconds: z.number().nonnegative(), sizeBytes: bytes, neededBytes: bytes, freeBytes: bytes, framesToDraw: frame,
      /** Whether every part that the last export was made of is still here. */
      isLastKept: z.boolean(),
    }),
  },
  /** Offers the film of the open project, so that its stretches can be drawn before anybody orders an export. Takes the place of an earlier offer. */
  "ahead.begin": {
    ability: "parts",
    with: exportOrderSchema.pick({ projectId: true, width: true, height: true, frameRate: true, bitsPerSecond: true }).extend({ id: z.uuid(), stretches: z.array(orderedStretchSchema.required({ key: true })).min(1) }),
    value: done,
  },
  "ahead.stop": { ability: "parts", with: z.object({ id: z.uuid() }), value: done },
  /** What the one project uses of the kept parts, the other uses too. */
  "projects.copied": { ability: "parts", with: z.object({ projectId: z.uuid(), copyId: z.uuid() }), value: done },
  /** The parts that nothing else uses go, and its finished exports leave the list. */
  "projects.deleted": { ability: "parts", with: z.object({ projectId: z.uuid() }), value: done },
  /** Opens a window that nobody sees, for the code that somebody wrote for a look: closed off, without net, links or storage. It shows this document alone. Its port comes to the page's window as `programPortSchema` says. */
  "programs.open": { ability: "programs", with: z.object({ id: z.uuid(), document: z.string().min(1).max(MOST_PROGRAM_PAGE_LETTERS) }), value: done },
  /** Ends it at once, whatever its code is at. */
  "programs.close": { ability: "programs", with: z.object({ id: z.uuid() }), value: done },
  /** Every question about agents is asked for an opened project or for the page of looks. The latter comes with the ability "looks" as well. */
  "agents.list": { ability: "agents", with: about({}), value: agentTabsSchema },
  /** Remembered for the project, or for the looks, while Workbench runs. */
  "agents.choose": { ability: "agents", with: about({ tabId: z.uuid() }), value: done },
  /** Types the words into the agent's tab and sends them. Whether the agent is free is looked at again. */
  "agents.send": { ability: "agents", byPress: true, with: about({ tabId: z.uuid(), words: requestWordsSchema }), value: z.object({ outcome: sendOutcomeSchema }) },
  /** Opens a tab with an agent, in Workbench's own folder. */
  "agents.start": { ability: "agents", byPress: true, with: about({ agent: startableAgentSchema }), value: startAnswerSchema },
  /** Stops the agent of this run in its tab, and lets nothing of the run pass to the product any more. */
  "agents.stop": { ability: "agents", byPress: true, with: about({ runId: z.uuid() }), value: done },
  /** The product has a new comment of the founder. It asks for nothing. */
  "comments.written": { ability: "agents", with: z.object({ projectId: z.uuid(), commentId: z.uuid(), number: z.int().positive() }), value: done },
} as const satisfies Readonly<Record<string, QuestionShape>>

export type QuestionName = keyof typeof EDITOR_QUESTIONS
export type LinkInput<Name extends QuestionName> = z.output<(typeof EDITOR_QUESTIONS)[Name]["with"]>
export type LinkValue<Name extends QuestionName> = z.output<(typeof EDITOR_QUESTIONS)[Name]["value"]>

/** What every question looks like. Its name is read on its own, because a newer page may ask what this side doesn't know. */
export const questionSchema = z.object({ v: z.literal(EDITOR_LINK_VERSION), do: z.string().min(1), with: z.record(z.string(), z.unknown()) })

export const problemSchema = z.object({
  code: z.enum(["NotAVideo", "NotUsable", "NoPicture", "CantBeRead", "AnotherRecording", "NotHere", "Closed", "NoRoom", "FolderRefused", "Unsupported"]),
  fileName: z.string().min(1).optional(),
  lengthMs: milliseconds.optional(),
  missingBytes: bytes.optional(),
})
export type Problem = z.infer<typeof problemSchema>
export type Answer<Value> = { readonly ok: true, readonly value: Value } | { readonly ok: false, readonly problem: Problem }

/** What Workbench tells the page without being asked. */
export const linkEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tools"), state: pageToolsSchema }),
  z.object({ kind: z.literal("words"), key: transcriptionKey, writtenMs: milliseconds, part: heardPartSchema.nullable() }),
  z.object({ kind: z.literal("voice"), state: voiceStateSchema }),
  z.object({ kind: z.literal("exports"), exports: z.array(videoExportSchema) }),
  z.object({ kind: z.literal("copy"), id: z.uuid(), copy: z.enum(["Play", "Full"]), part: z.int().nonnegative() }),
  /** A stretch of an export that the page draws now. With `needsPictures` it hands over whole pictures, and Workbench encodes them. */
  z.object({ kind: z.literal("stretch"), exportId: z.uuid(), index: z.int().nonnegative(), needsPictures: z.boolean() }),
  /**
   * Stretches of an export whose stretches have keys, or of an offer, for the page to draw one after the other. It takes the place
   * of every earlier one, and an empty list says to stop. Pieces of H.264 go to the address `stretch/<exportId>/<index>?at=<byte>`,
   * each with where it begins in its stretch: one that begins at 0 begins the stretch anew.
   */
  z.object({ kind: z.literal("stretches"), exportId: z.uuid(), indexes: z.array(z.int().nonnegative()), needsPictures: z.boolean() }),
  /** A file was added, moved or found again. */
  z.object({ kind: z.literal("files") }),
  z.object({ kind: z.literal("agentExport"), projectId: z.uuid(), fileName: z.string().min(1).nullable(), size: exportSizeSchema.nullable(), request: z.string().min(1) }),
  /** An agent wants to see the finished picture at these moments of the film. */
  z.object({ kind: z.literal("agentLook"), projectId: z.uuid(), momentsMs: z.array(milliseconds).min(1).max(MOST_MOMENTS), request: z.uuid() }),
  /**
   * An agent wants to see a piece of a look, or without one the whole look. No project belongs to it, so any page of the product
   * draws it. The moments are those of the piece itself.
   */
  z.object({ kind: z.literal("agentPieceLook"), lookId: z.uuid(), pieceId: z.uuid().nullable(), momentsMs: z.array(milliseconds).min(1).max(MOST_MOMENTS), isLarge: z.boolean(), request: z.uuid() }),
  /** Something about the agents in the console's tabs is different now: "agents.list" says what. */
  z.object({ kind: z.literal("agents") }),
  /** The window of a program ended by itself, or was closed for the memory that it took. */
  z.object({ kind: z.literal("programs.ended"), id: z.uuid(), why: z.enum(["Crashed", "TookTooMuch"]) }),
])
export type LinkEvent = z.infer<typeof linkEventSchema>

/**
 * What the page's window hears when the port of a stretch arrives, as a message from the window itself with that one port.
 * The page posts each picture of the stretch into it, in order: NV12, as bytes. The engine answers each with one message, and
 * the page closes the port after the last answer. A port that Workbench closes was given up.
 */
export const stretchPortSchema = z.object({ kind: z.literal(STRETCH_PORT), exportId: z.uuid(), index: z.int().nonnegative() })

/** What a page's window hears when the port of a program's window arrives, as a message from the window itself with that one port. */
export const programPortSchema = z.object({ kind: z.literal(PROGRAM_PORT), id: z.uuid() })

/** What a port is for that a page gets. */
export type PortNote = z.infer<typeof stretchPortSchema> | z.infer<typeof programPortSchema>
