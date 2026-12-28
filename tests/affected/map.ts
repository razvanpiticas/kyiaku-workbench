/**
 * Which Playwright specs cover which source files. The end-to-end, native and live specs start the whole app and import
 * none of its source, so no import graph finds them: each entry says what the specs exercise. Vitest finds its own tests
 * through the imports (`vitest related`), so `unit` names only the tests that read a file without importing it.
 *
 * A path that no entry, `EVERYTHING` or `NOTHING` names selects everything. `affected.test.ts` fails on a source file or
 * a spec that belongs to no entry, and on a name here that matches no file.
 */

export type Project = "e2e" | "native" | "live" | "video"

export interface Entry {
  /** What the files do, which says why these specs cover them. */
  readonly why: string
  /** Globs from the root of the checkout, with forward slashes. */
  readonly sources: readonly string[]
  readonly e2e?: Specs
  readonly native?: Specs
  readonly live?: Specs
  readonly video?: Specs
  /** Vitest files that read the sources without importing them. */
  readonly unit?: readonly string[]
  /** A file of the tests that uses the sources by a name it puts together: what uses it is selected too. */
  readonly usedLike?: string
  /** Checks of the whole checkout that a change here needs: ESLint on every file, every unit test, or Playwright listing every spec of every project. */
  readonly whole?: readonly Whole[]
  /** Sources that are lists whose rows don't know each other. */
  readonly rows?: Rows
}

/** A change that only adds rows to these lists leaves all others as they were, so it selects other specs than its entry. */
export interface Rows {
  /** The form of a row in each list. An import on a line of its own counts too: one that doesn't load fails the type check. */
  readonly of: Readonly<Record<string, RegExp>>
  /** One row in another's place counts too. Left out where a row that goes takes something away from everybody. */
  readonly mayChange?: true
  /** What a row can break, besides what its feature's own files select. Left out for one that breaks nothing there. */
  readonly e2e?: Specs
  readonly native?: Specs
}

export type Whole = "lint" | "units" | "list"

/** Spec names without folder and ending, or every spec of the project. */
export type Specs = readonly string[] | "all"

/**
 * What installs, compiles and bundles the program: a change here selects every test. How the tests run is not here: the
 * test tools' own files have entries in `MAP` that select only the checks they can change.
 */
export const EVERYTHING: readonly string[] = [
  "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "tsconfig.json", "packaging/{build,bundles,channel}.ts",
]

/**
 * The manifests. A change of one selects everything, unless only fields in `QUIET_FIELDS` changed: what a manifest
 * installs, or how Node loads the program, can change any test.
 */
export const MANIFESTS: readonly string[] = ["package.json", "apps/*/package.json", "packages/*/package.json", "packaging/package.json"]

/** Manifest fields that change no test: commands for people, and the paths of a package's modules, which the type check resolves. */
export const QUIET_FIELDS: readonly string[] = ["scripts", "exports", "description"]

/** Words for people and other tools, which no test reads. */
export const NOTHING: readonly string[] = [
  "*.md", ".docs/**", ".impeccable/**", ".fuseki/**", ".claude/**", ".gitignore", ".gitattributes", ".gitleaks.toml", "LICENSE",
]

/** Only these run on Windows. Files ending in `.linux.spec.ts` run only on Linux, in the container. */
export const WINDOWS_ONLY: readonly string[] = [
  "tests/e2e/pointer.spec.ts", "tests/native/install.spec.ts", "tests/native/login-task.spec.ts", "tests/native/presence.spec.ts",
  "tests/native/remove.spec.ts", "tests/native/session.spec.ts", "tests/native/tabs.spec.ts", "tests/native/window.spec.ts",
]

/** Native specs that run on Windows and in the container too, as stages of `tests/native/linux/run.sh`. */
export const ALSO_ON_LINUX: readonly string[] = ["tests/native/restart.spec.ts", "tests/native/update.spec.ts"]

/** End-to-end specs that need the keyboard focus or real window input of the one desktop, or measure time. */
export const ALONE: readonly string[] = ["layout", "pointer", "realm", "speed", "tabs"]

/** Every end-to-end spec that starts an agent's session in a tab of the console. */
const SESSIONS = [
  "accounts", "compare", "focus", "layout", "marks", "messages", "metrics", "navigation", "page", "pointer", "realm", "reload",
  "session", "setup", "speed", "tabs", "together", "update",
]
/** What reads the Settings screen and its rows. */
const SETTINGS = ["accounts", "compare", "focus", "layout", "optional-tools", "page", "pointer", "presence", "realm", "reload", "session", "setup", "tabs", "update"]
/** What draws the line between a record's title and the site. */
const LINE = ["focus", "marks", "messages", "metrics", "together"]
/** What an agent does on the page of a site. */
const PAGE = ["page", "marks", "compare", "focus", "navigation", "speed", "tabs", "together", "metrics"]
/** What shows a record that a tool changed. */
const SHOWN = ["focus", "metrics", "navigation", "speed", "tabs", "together", "messages", "pointer", "compare"]
/** What uses a product's tools through the session. */
const TOOLS = ["accounts", "compare", "focus", "messages", "metrics", "navigation", "page", "pointer", "realm", "speed", "tabs", "together"]
/** Native specs that start the installed program and read its window through a debugging port. */
const OPENED = ["full-disk.linux", "overtaken.linux", "restart", "update", "update.linux"]
/** Native specs of the update and its trial. */
const UPDATES = [...OPENED, "released.linux", "remove"]
/** Native specs of the Workbench that the helper starts without its window. */
const BACKGROUND = ["background", "background.linux"]
/** Native specs of the helper and its startup entry. */
const HELPER = [...BACKGROUND, "presence", "presence.linux", "login-task", "remove", "remove.linux", "update", "update.linux", "full-disk.linux", "restart", "install"]
/** Native specs that start Workbench itself. The others check the test tools or a startup entry with a program of their own. */
const STARTS_WORKBENCH = [
  ...BACKGROUND,
  "agents", "full-disk.linux", "install", "install.linux", "overtaken.linux", "pointer.linux", "presence", "presence.linux", "released.linux",
  "remove", "remove.linux", "restart", "session", "shells.linux", "tabs", "tools.linux", "update", "update.linux",
]
/** Native specs with real agents in the console. */
const REAL_AGENTS = ["agents", "tabs", "session", "install.linux", "tools.linux", "shells.linux"]
/**
 * Native specs that use the window's own screens. How a screen looks and works is proven by the end-to-end specs, so the
 * other installed copies, the many updates among them, aren't started again for a change of the page.
 */
const SCREENS = ["session", "restart", "install", "pointer.linux"]
/** Native specs that start an installed or packaged program. The others start the build in dist/. */
const PACKAGED = STARTS_WORKBENCH.filter(name => !["agents", "tabs", "pointer.linux"].includes(name))
/** Native specs of the Linux packages themselves. */
const LINUX_PACKAGES = ["install.linux", "released.linux", "presence.linux", "update.linux", "remove.linux", "overtaken.linux", "full-disk.linux", "shells.linux"]
/** Loads every live site and signs in there. The other live specs prove what an agent does on them. */
const LIVE_SITES = ["sites"]

/** An import that stands on a line of its own. */
export const IMPORT_ROW = /^import (?:type )?\{ [^{}]+ \} from "[^"]+"$/

export const MAP: readonly Entry[] = [
  {
    why: "How the window looks: colours, sizes and places of every screen",
    sources: ["apps/desktop/src/renderer/theme.css", "apps/desktop/src/renderer/fonts/**"],
    e2e: ["focus", "layout", "messages", "optional-tools", "pointer", "presence", "realm", "routine-rows", "session", "setup", "tabs", "together", "update"],
    native: ["pointer.linux"],
  },
  {
    why: "How Setup, Settings and Routines look",
    sources: ["apps/desktop/src/renderer/setup.css"],
    e2e: ["layout", "optional-tools", "pointer", "presence", "realm", "routine-rows", "session", "setup", "update"], native: ["pointer.linux"],
  },
  {
    why: "The core of the page: every screen goes through it",
    sources: ["apps/desktop/src/renderer/{app.tsx,main.tsx,index.html,bridge.ts,workspace.tsx,menu.tsx,start.ts,stray-press.ts,products.tsx}"],
    e2e: "all", native: SCREENS, live: LIVE_SITES,
  },
  {
    why: "Finding the agents, checking them and what setup keeps of it",
    sources: [
      "apps/desktop/src/application/setup.ts", "apps/desktop/src/domain/setup.ts", "packages/contracts/src/setup.ts",
      "packages/agents/src/{index,agent-adapter,executable,installed-agents,failure,powershell,unless-aborted}.ts", "packages/programs/src/{index,environment,failure,process}.ts",
      "packages/agents/src/{claude-code,codex}/{index,probe}.ts",
    ],
    e2e: "all", native: [...REAL_AGENTS, "install"],
  },
  {
    why: "The products' sites in their tabs, and who is signed in there",
    sources: [
      "apps/desktop/src/infrastructure/views/{realm-view,realm-memberships,site-session,site-connection,product-records}.ts",
      "apps/desktop/src/application/realm-access.ts", "packages/contracts/src/product.ts", "packages/products/src/{index,descriptor}.ts",
      "packages/products/src/*/descriptor.ts",
    ],
    e2e: "all", native: ["agents", "tabs", "restart", "update", "pointer.linux"], live: "all",
    // Addresses that only the member's own press reaches. The guard goes through them one by one.
    rows: { of: { "packages/products/src/benevox/descriptor.ts": /^\s+(?:\w+: \[)?(?:`\$\{new URL\(gateway\)\.hostname\}\/studio\/[\w/*-]+`(?:, )?)*\]?,?$/ }, e2e: ["page", "start"] },
  },
  {
    why: "The program's start, window, settings and bridge",
    sources: [
      "apps/desktop/src/main.ts", "apps/desktop/src/bootstrap.ts", "apps/desktop/src/infrastructure/schemes.ts", "apps/desktop/src/{domain/open-link,application/link-visits,infrastructure/link-registration}.ts", "apps/desktop/src/composition/{core,product-lines,run-server,window}.ts", "apps/desktop/src/presentation/{ipc,host-events}.ts",
      "apps/desktop/src/preload/index.ts", "apps/desktop/src/infrastructure/{main-window,lifetime,own-session,local-page,input-check,processes,safe-cause,expected-problems,settings-store,application-menu}.ts",
      "packages/contracts/src/{index,workspace}.ts", "apps/desktop/src/application/preferences.ts",
    ],
    e2e: "all", native: STARTS_WORKBENCH, live: LIVE_SITES,
    // A name that is missing or stands twice fails the type check. What a row does belongs to the files behind it, which have entries of their own.
    rows: {
      of: {
        "packages/contracts/src/workspace.ts": /^ {2}(?:\w+: "workbench:[\w-]+",|\w+\(.*\): Promise<.+>|\/\*\* .* \*\/)$/,
        "apps/desktop/src/presentation/ipc.ts": /^ {2}handle\(CHANNEL\.\w+, .+\)$/,
        "apps/desktop/src/preload/index.ts": /^ {2}\w+: .* => ipcRenderer\.invoke\(CHANNEL\.\w+.*\),$/,
        // Hands the editor what the window made already. What it does with it belongs to the editor's wiring.
        "apps/desktop/src/composition/window.ts": /^ {2}editor\.follow\(\{ [\w, ]+ \}\)$/,
      },
      e2e: ["start"],
    },
  },
  {
    why: "The video editor's wiring, which every start with a window goes through, and its answers to Benevox's page",
    sources: ["apps/desktop/src/composition/{editor,editor-answers,editor-console}.ts"],
    e2e: ["editor", "start"],
  },
  {
    why: "The video editor's link between Benevox's page and this computer",
    sources: [
      "packages/contracts/src/{editor,editor-files,editor-values,editor-wire}.ts", "apps/desktop/src/preload/editor.ts", "apps/desktop/src/presentation/editor-link.ts",
      "apps/desktop/src/infrastructure/editor/habits-file.ts",
    ],
    e2e: ["editor", "programs"],
  },
  {
    why: "The pages in which programs run",
    sources: ["apps/desktop/src/application/editor/program-pages.ts", "apps/desktop/src/infrastructure/editor/closed-window.ts", "apps/desktop/src/preload/program.ts"],
    e2e: ["programs"],
  },
  {
    why: "The files that the founder adds: the list of them, what is kept of each, and the address where the page reads them",
    sources: [
      "apps/desktop/src/application/editor/{local-files,file-kinds,line-ups,copies,or-aborted,sample,transcriptions,voice-cleaning}.ts",
      "apps/desktop/src/infrastructure/editor/{file-list-store,file-names,pasted-files,look-files,local-disk,file-window,media-address,byte-range,project-pictures,recording-cache,cached-copies,heard-words-store,kept-sample}.ts", "tests/fixtures/file-window.mjs",
    ],
    e2e: ["editor"],
  },
  {
    why: "The finished videos: the line of exports, their folders, and the pages that draw them",
    sources: [
      "apps/desktop/src/application/editor/{copied-recordings,exports,export-check,export-fault,export-folders,export-list,export-making,export-needs,export-pace,export-plan,export-ports,export-progress,export-run,export-size,export-sound,film-sound-parts,film-loudness,drawn-stretches,kept-parts,making-ahead,measured-work,or-aborted}.ts",
      "apps/desktop/src/infrastructure/editor/{computer-folders,export-store,drawing-pages,part-store,parts-maker}.ts",
    ],
    e2e: ["editor"],
  },
  {
    why: "What an agent does with the videos of this computer",
    sources: ["packages/contracts/src/video-actions.ts", "apps/desktop/src/application/editor/{agent-tools,agent-looks,page-photos}.ts", "apps/desktop/src/infrastructure/editor/{member-projects,member-work,photo-window,project-pages,public-net}.ts", "packages/products/src/benevox/looks.ts"],
    e2e: ["editor"],
  },
  {
    why: "The founder's request to an agent in a tab: which one is free, handing it one line, which project or look it works on, and the comments written for it",
    sources: ["apps/desktop/src/application/editor/{agent-tabs,agent-tabs-ports,agent-work,page-open,agent-failure,editor-comments,unsent-text}.ts"],
    e2e: ["editor"], native: ["handing"],
  },
  {
    why: "How the video engine writes, and what it says when nothing more fits",
    sources: ["packages/video-engine/src/{full-disk,running-program,stretch-intake,sound-part,film-writer,serve-engine}.ts"],
    native: ["full-disk.linux"],
  },
  {
    why: "The video engine, a program of its own that works with the video tools",
    sources: ["packages/video-engine/{src/**,package.json}", "apps/desktop/src/engine.ts", "apps/desktop/src/application/editor/video-engine.ts", "apps/desktop/src/infrastructure/editor/{engine-process,stretch-ports}.ts"],
    e2e: ["editor"], video: "all",
  },
  {
    why: "What somebody measures by hand with the video engine, and the recordings made for it, which no spec uses",
    sources: ["packages/video-engine/measure/**"],
  },
  {
    why: "A stretch of a video as the page encodes it on a video chip",
    sources: ["tests/fixtures/chip-stretch.h264"],
    video: ["exports"], unit: ["packages/video-engine/src/h264-sets.test.ts"],
  },
  {
    why: "What the mixer must give for each case, the same in Benevox",
    sources: ["tests/fixtures/sound-mix-v1.json"],
    unit: ["packages/video-engine/src/sound-mix.test.ts"],
  },
  {
    why: "The video tools: their download, their row in Settings, and what puts them together and signs their list",
    sources: [
      "packages/contracts/src/video-tools.ts", "apps/desktop/src/application/editor/{video-tools,video-tools-row,workbench-update}.ts",
      "apps/desktop/src/infrastructure/editor/signed-video-tools.ts", "apps/desktop/src/renderer/{video-editing-row.tsx,finished-parts-row.tsx,file-size.ts}",
      "packaging/video-tools/**", "tests/fixtures/video-tools.mjs",
    ],
    e2e: ["editor"], video: "all",
  },
  {
    why: "The size of the terminal text",
    sources: ["apps/desktop/src/renderer/text-sizes.tsx"],
    e2e: ["layout", "messages", "focus", "together", "pointer"], native: ["pointer.linux"],
  },
  {
    why: "Console messages: lists, changes and questions of the agent",
    sources: ["apps/desktop/src/renderer/{messages.tsx,keep-in-view.ts}", "packages/contracts/src/console-messages.ts", "apps/desktop/src/application/questions.ts"],
    e2e: ["messages", "together", "focus", "page", "tabs", "setup", "update", "pointer"], native: ["agents", "tabs", "pointer.linux"],
  },
  {
    why: "The console's tabs, terminals, sessions and the links of an agent to its session",
    sources: [
      "apps/desktop/src/renderer/{console-tabs.tsx,tabs.ts,tab-strip.ts,new-tab.tsx,folder.ts,terminal.tsx,terminal-views.ts,program-status.ts,input-line.ts,agent-watch.ts,failure-words.ts}",
      "apps/desktop/src/application/{sessions,terminals}.ts", "apps/desktop/src/infrastructure/{pty,shells,shell-environment,tab-keys}.ts",
      "apps/desktop/src/infrastructure/session/**", "apps/desktop/src/launcher/**", "packaging/csharp.ts", "packages/contracts/src/session-bridge.ts",
      "packages/agents/src/{claude-code,codex}/launch.ts", "packages/agents/src/terminal-step.ts",
    ],
    // The page of the video editor hears what the agents in the tabs do.
    e2e: [...SESSIONS, "editor"], native: [...REAL_AGENTS, "handing", "pointer.linux"], live: ["agents"],
    unit: ["apps/desktop/src/infrastructure/session/windows-link.test.ts"],
  },
  {
    why: "The line from a record's title to the site",
    sources: ["apps/desktop/src/renderer/{thread.tsx,connector.ts}"],
    e2e: [...LINE, "speed", "navigation", "pointer"], native: ["pointer.linux"], live: ["focus"],
  },
  {
    why: "The update bar and the restart question",
    sources: ["apps/desktop/src/renderer/{updates.tsx,leaving.tsx}"],
    e2e: ["update", "together", "session", "page", "realm", "pointer"], native: [...UPDATES, "pointer.linux"],
  },
  {
    why: "The Routines screen",
    sources: ["apps/desktop/src/renderer/{routines.tsx,routine-row.tsx,routine-panel.tsx,routine-words.ts,schedule-words.ts,finish-setup.ts}"],
    e2e: ["presence", "routine-rows", "routine-choice", "setup", "pointer"], native: ["presence", "presence.linux", "pointer.linux"], live: ["sites"],
  },
  {
    why: "Setup and Settings: the agents' checklist, its rows and the review of an installation",
    sources: ["apps/desktop/src/renderer/{agent-checklist.tsx,tool-row.tsx,review.tsx}"],
    e2e: [...SETTINGS, "pointer"], native: ["install", "install.linux", "tools.linux", "pointer.linux"],
  },
  {
    why: "The products' rows in Settings and their marks",
    sources: ["apps/desktop/src/renderer/product-row.tsx", "apps/desktop/src/renderer/marks/**"],
    e2e: ["realm", "compare", "accounts", "layout", "tabs", "pointer"], native: ["pointer.linux"], live: ["sites", "console"],
  },
  {
    why: "What an agent does on the page of a site, and which of the site's requests it may send",
    sources: [
      "apps/desktop/src/application/{page-driver,page-tools,page-refusals}.ts",
      "apps/desktop/src/infrastructure/views/{page-script,page-finder,page-geometry,debugger,request-guard,site-world,site-wakefulness}.ts",
      "packages/contracts/src/page-actions.ts", "packages/products/src/{site-agent,member-only}.ts",
    ],
    e2e: PAGE, native: ["agents", "tabs"], live: ["agents", "speed", "deletes", "console", "focus"],
    // A name with its words, or a name that no other site has an address for.
    rows: { of: { "packages/products/src/member-only.ts": /^\s+\w+: (?:"[^"]+"|\[\]),$/ }, e2e: ["page"] },
  },
  {
    why: "An agent's marks on a page",
    sources: ["apps/desktop/src/infrastructure/views/{mark-script,overlay}.ts"],
    e2e: ["marks", "speed", "page", ...LINE, ...SHOWN], live: ["focus"],
  },
  {
    why: "The sites' navigation contract and the router fallback",
    sources: ["apps/desktop/src/infrastructure/views/{navigation-script,site-navigation}.ts"],
    e2e: ["navigation", "speed", "focus", "metrics", "tabs", "page", "marks"], live: ["speed", "focus"],
  },
  {
    why: "Showing a record that changed, found by its address",
    sources: [
      "apps/desktop/src/application/reveal-change.ts", "packages/contracts/src/change.ts", "packages/products/src/{focus,plain-address}.ts",
      "packages/products/src/*/focus.ts",
    ],
    e2e: SHOWN, live: ["focus", "console"],
  },
  {
    why: "The products' tools in a session, as the account on each site",
    sources: [
      "apps/desktop/src/application/{product-tools,compare,account-news}.ts", "apps/desktop/src/infrastructure/access/{catalogue-store,line-tools,product-line,product-source,site-access}.ts",
      "apps/desktop/src/composition/session-server.ts", "apps/desktop/src/presentation/{desk,product-desk,bridge}.ts", "packages/products/src/{tool-server,reads,account}.ts",
      "packages/products/src/lists.ts", "packages/products/src/*/{reads,projects}.ts", "packages/products/src/fuseki/reference-code.ts", "packages/agents/src/{product-bridge,host}.ts",
    ],
    e2e: TOOLS, native: ["agents", "tabs", "install.linux"], live: ["console", "deletes", "agents"],
    // What a tool says of itself. No spec reads it, and its unit test runs in any case.
    rows: { of: { "apps/desktop/src/presentation/bridge.ts": /^(?:const [A-Z_]+ = |\s+)"[^"]+",?$/ }, mayChange: true },
  },
  {
    why: "The products' routines, and which of them run on this computer",
    sources: [
      "apps/desktop/src/application/{routines,routine-lists,routine-rows,routine-book,old-entries,product-answer}.ts", "apps/desktop/src/infrastructure/access/runner-line.ts",
      "apps/desktop/src/infrastructure/routines/routine-book.ts", "packages/products/src/routine-runner.ts", "packages/contracts/src/routines.ts",
    ],
    e2e: ["routine-rows", "routine-choice", "routine-runs", "routine-missed", "presence"], native: BACKGROUND, live: ["sites", "routines"],
  },
  {
    why: "What a product's plugin added for a routine to the computer's own scheduler",
    sources: ["apps/desktop/src/infrastructure/routines/scheduler-entries.ts", "tests/native/plugin-entry.ts"],
    e2e: ["routine-choice"], native: ["plugin-entry", "plugin-entry.linux"],
  },
  {
    why: "The contract that the products answer about their routines, with its examples",
    sources: ["tests/fixtures/routine-runner-v1.json"],
    unit: ["tests/contracts/routine-runner.test.ts"],
  },
  {
    why: "Routines that run here: the agents at work without anybody there",
    sources: [
      "apps/desktop/src/application/{routine-work,routine-runner,routine-contacts,routine-jobs,routine-now}.ts", "apps/desktop/src/domain/wake.ts",
      "apps/desktop/src/infrastructure/routines/{wake-file,unattended-agents}.ts", "packages/agents/src/{claude-code,codex}/unattended.ts",
    ],
    e2e: ["routine-runs", "routine-missed", "routine-choice"], native: BACKGROUND, live: ["routines"],
  },
  {
    why: "Installing the agents from their publishers and signing them in",
    sources: [
      "packages/agents/src/{claude-code,codex}/{install,auth,update}.ts", "packages/agents/src/{publisher,reviewed-install,platform-signature}.ts", "packages/programs/src/{download,file-digest}.ts",
      "packages/agents/src/codex/{publisher-script,app-server}.ts", "packages/agents/src/claude-code/release-key.ts",
    ],
    e2e: ["setup", "session", "optional-tools", "layout", "presence", "pointer", "tabs"], native: ["install.linux", "tools.linux", "agents", "tabs"],
  },
  {
    why: "The optional tools Treg and last30days in the agents' profiles",
    sources: ["packages/agents/src/{treg,treg-claude,treg-codex,treg-link,last30days,last30days-engine,last30days-plugin,profile-tool}.ts"],
    e2e: ["optional-tools", "setup", "session", "presence"], native: ["tools.linux", "install.linux"],
  },
  {
    why: "The helper, its startup entry and its check-ins",
    sources: [
      "apps/helper/src/**", "apps/desktop/src/application/presence.ts", "apps/desktop/src/domain/presence.ts",
      "apps/desktop/src/infrastructure/{helper-link,helper-tool,login-registration,system-programs}.ts", "packages/contracts/src/{helper,device}.ts",
    ],
    e2e: ["presence", "routine-rows", "update", "pointer"], native: HELPER,
  },
  {
    why: "Updates, their trial and the restart",
    sources: [
      "apps/desktop/src/application/{updates,restart}.ts", "apps/desktop/src/infrastructure/{updater,signed-releases,signed-download,folders,trial,bundle-store,running-programs}.ts",
      "apps/desktop/src/domain/versions.ts", "packages/contracts/src/{release,restart}.ts",
    ],
    e2e: ["update", "together", "session", "page", "realm", "pointer"], native: UPDATES,
  },
  {
    why: "Full screen, of the window and of a page that fills it, and what else a site may use of this computer",
    sources: ["apps/desktop/src/infrastructure/fullscreen.ts", "apps/desktop/src/infrastructure/views/{site-fullscreen,site-permissions}.ts"],
    e2e: ["editor", "layout", "navigation", "presence", "update", "pointer"], native: ["pointer.linux"],
  },
  {
    why: "The switches that would let another program drive the app",
    sources: ["apps/desktop/src/domain/remote-control.ts"],
    e2e: ["start"], native: [...OPENED, "released.linux"],
  },
  {
    why: "Usage events and the analyst's report",
    sources: [
      "apps/desktop/src/application/{metrics,measures}.ts", "apps/desktop/src/infrastructure/tracking.ts", "apps/desktop/src/domain/week.ts",
      "apps/desktop/src/usage-report.ts", "packages/contracts/src/metrics.ts",
    ],
    e2e: ["metrics"], live: ["metrics"],
  },
  {
    why: "What the packages hold and how they are signed",
    sources: ["packaging/{package,signing,folder-size}.ts", "packaging/resources/*"],
    native: PACKAGED,
  },
  {
    why: "The licence texts that a package only carries along, and no program reads",
    sources: ["packaging/resources/licenses/**"],
    native: ["install", "install.linux"],
  },
  {
    why: "Where versions are kept, and the signed manifest that an update is checked with",
    sources: ["packaging/{layout,install,release}.ts", "packaging/windows/**"],
    e2e: ["update"], native: [...UPDATES, "install"],
  },
  {
    why: "The installer's hooks and the removal",
    sources: ["packaging/remove.ts"],
    e2e: ["presence"], native: ["install", "remove", "remove.linux", "update"],
    // Which folders go with Workbench.
    rows: { of: { "packaging/remove.ts": /^(?:const VIDEO_FOLDERS = \[(?:"\w+"(?:, )?)+\]|\s*(?:\/\*\*|\*|\/\/).*)$/ }, mayChange: true, native: ["remove", "remove.linux"] },
  },
  {
    why: "The Linux packages: their folders, profiles and signatures",
    sources: ["packaging/linux/**"],
    native: LINUX_PACKAGES,
  },
  {
    why: "The names of the package files",
    sources: ["packaging/release-files.ts"],
    native: ["install", "install.linux", "released.linux"],
  },
  {
    why: "The release's version, tag and notes, and the macOS paths, which only unit tests can prove here",
    sources: ["packaging/release-plan.ts", "packaging/macos/**"],
  },
  {
    why: "pnpm dev, its fake world and the local Benevox, which the build leaves out of the program the tests run",
    sources: ["apps/desktop/src/infrastructure/dev-page.ts", "packaging/{dev,dev-e2e}.ts", "packaging/dev-hook.mjs", "packages/products/src/benevox/local.ts", "tests/fixtures/dev-world.{ts,mjs}"],
    unit: ["packaging/dev-mode.test.ts"],
  },
  {
    why: "What the publishers really served, which the fake publishers answer by version",
    sources: ["tests/fixtures/publishers/**"],
    usedLike: "tests/fixtures/publishers.ts",
  },
  {
    why: "The signed releases that the update specs install, broken on purpose from 0.3.0",
    sources: ["tests/fixtures/{package-updates.ts,broken-main.js}"],
    native: UPDATES,
  },
  {
    why: "ESLint's rules, which the type check and the tests don't read",
    sources: ["eslint.config.js", "eslint.boundaries.js"],
    whole: ["lint"], unit: ["eslint.config.test.ts"],
  },
  {
    why: "Which unit tests Vitest finds and how it runs them",
    sources: ["vitest.config.ts"],
    whole: ["units"],
  },
  {
    why: "How Playwright finds and starts the specs: every project is listed, and one spec starts the app through it",
    sources: ["playwright.config.ts", "tests/electron-ready.ts"],
    whole: ["list"], e2e: ["start"],
  },
  {
    why: "The Linux container's image and its runner: the image is built, and one stage installs a package and runs in it",
    sources: ["tests/native/linux/{Dockerfile,run.sh}", ".dockerignore"],
    native: ["released.linux"],
  },
  {
    why: "The window manager of the container",
    sources: ["tests/native/linux/desktop.sh"],
    native: ["pointer.linux"],
  },
  {
    why: "The stand-in for Treg in the container",
    sources: ["tests/native/linux/treg.{sh,mjs}"],
    native: ["tools.linux", "install.linux"],
  },
  {
    why: "The rpm check on Fedora, which is run by hand and by no spec",
    sources: ["tests/native/linux/rpm.sh"],
  },
  {
    why: "The release workflow, proven by its runs on GitHub",
    sources: [".github/workflows/release.yml"],
  },
  {
    why: "This selection. playwright.config.ts reads ALONE from it to form the projects",
    sources: ["tests/affected/**"],
    unit: ["tests/affected/affected.test.ts"], whole: ["list"],
  },
  {
    why: "The test tools that find and press native windows",
    sources: ["tests/native/{windows.ts,window.ps1,wait-for.ps1,passing-windows.ps1,inactive-dialog.ps1}"],
    native: ["window"],
  },
]
