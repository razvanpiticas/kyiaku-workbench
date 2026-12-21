/**
 * Which Playwright specs cover which source files. The end-to-end, native and live specs start the whole app and import
 * none of its source, so no import graph finds them: each entry says what the specs exercise. Vitest finds its own tests
 * through the imports (`vitest related`), so `unit` names only the tests that read a file without importing it.
 *
 * A path that no entry, `EVERYTHING` or `NOTHING` names selects everything. `affected.test.ts` fails on a source file or
 * a spec that belongs to no entry, and on a name here that matches no file.
 */

export type Project = "e2e" | "native" | "live"

export interface Entry {
  /** What the files do, which says why these specs cover them. */
  readonly why: string
  /** Globs from the root of the checkout, with forward slashes. */
  readonly sources: readonly string[]
  readonly e2e?: Specs
  readonly native?: Specs
  readonly live?: Specs
  /** Vitest files that read the sources without importing them. */
  readonly unit?: readonly string[]
  /** A file of the tests that uses the sources by a name it puts together: what uses it is selected too. */
  readonly usedLike?: string
}

/** Spec names without folder and ending, or every spec of the project. */
export type Specs = readonly string[] | "all"

/** The build, the toolchain and what installs: a change here selects every test. */
export const EVERYTHING: readonly string[] = [
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "tsconfig.json", "playwright.config.ts", "vitest.config.ts",
  "eslint.config.js", "eslint.boundaries.js", "eslint.config.test.ts", ".dockerignore", "apps/*/package.json", "packages/*/package.json",
  "packaging/package.json", "packaging/{build,bundles,csharp,channel}.ts", "tests/native/linux/**",
  "tests/electron-ready.ts",
]

/** Words for people and other tools, which no test reads. */
export const NOTHING: readonly string[] = [
  "*.md", ".docs/**", ".impeccable/**", ".fuseki/**", ".claude/**", ".gitignore", ".gitattributes",
]

/** Only these run on Windows. Files ending in `.linux.spec.ts` run only on Linux, in the container. */
export const WINDOWS_ONLY: readonly string[] = [
  "tests/e2e/pointer.spec.ts", "tests/native/install.spec.ts", "tests/native/login-task.spec.ts", "tests/native/presence.spec.ts",
  "tests/native/remove.spec.ts", "tests/native/session.spec.ts", "tests/native/tabs.spec.ts", "tests/native/window.spec.ts",
]

/** End-to-end specs that need the keyboard focus or real window input of the one desktop, or measure time. */
export const ALONE: readonly string[] = ["layout", "pointer", "realm", "speed", "tabs"]

/** Every end-to-end spec that starts an agent's session in a tab of the console. */
const SESSIONS = [
  "accounts", "compare", "focus", "layout", "marks", "messages", "metrics", "navigation", "page", "pointer", "realm", "reload",
  "routine-rows", "session", "setup", "speed", "tabs", "together", "update",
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
const TOOLS = ["accounts", "compare", "focus", "messages", "metrics", "navigation", "page", "pointer", "realm", "routine-rows", "speed", "tabs", "together"]
/** Native specs that start the installed program and read its window through a debugging port. */
const OPENED = ["full-disk.linux", "overtaken.linux", "restart", "update", "update.linux"]
/** Native specs of the update and its trial. */
const UPDATES = [...OPENED, "released.linux", "remove"]
/** Native specs of the helper and its startup entry. */
const HELPER = ["presence", "presence.linux", "login-task", "remove", "remove.linux", "update", "update.linux", "full-disk.linux", "restart", "install"]
/** Native specs with real agents in the console. */
const REAL_AGENTS = ["agents", "tabs", "session", "install.linux", "tools.linux", "shells.linux"]

export const MAP: readonly Entry[] = [
  {
    why: "The program's start, window, settings, bridge and core of the page: every screen goes through them",
    sources: [
      "apps/desktop/src/main.ts", "apps/desktop/src/bootstrap.ts", "apps/desktop/src/composition/**", "apps/desktop/src/presentation/ipc.ts",
      "apps/desktop/src/preload/**", "apps/desktop/src/infrastructure/{main-window,lifetime,own-session,local-page,input-check,processes,safe-cause,expected-problems,settings-store,application-menu}.ts",
      "apps/desktop/src/renderer/{app.tsx,main.tsx,index.html,theme.css,setup.css,bridge.ts,workspace.tsx,menu.tsx,start.ts,stray-press.ts,program-status.ts,products.tsx}",
      "apps/desktop/src/renderer/fonts/**", "packages/contracts/src/{index,workspace,setup,product}.ts",
      "apps/desktop/src/infrastructure/views/{realm-view,realm-memberships,site-session,site-connection,product-records}.ts",
      "apps/desktop/src/application/{realm-access,preferences}.ts", "packages/products/src/{index,descriptor}.ts", "packages/products/src/*/descriptor.ts",
      "apps/desktop/src/application/setup.ts", "apps/desktop/src/domain/setup.ts",
      "packages/agents/src/{index,agent-adapter,executable,installed-agents,process,failure,powershell,unless-aborted}.ts",
      "packages/agents/src/{claude-code,codex}/{index,probe}.ts",
    ],
    e2e: "all", native: "all", live: "all",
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
      "apps/desktop/src/renderer/{console-tabs.tsx,tabs.ts,tab-strip.ts,new-tab.tsx,folder.ts,terminal.tsx,terminal-views.ts}",
      "apps/desktop/src/application/{sessions,terminals}.ts", "apps/desktop/src/infrastructure/{pty,shells,shell-environment,tab-keys}.ts",
      "apps/desktop/src/infrastructure/session/**", "apps/desktop/src/launcher/**", "packages/contracts/src/session-bridge.ts",
      "packages/agents/src/{claude-code,codex}/launch.ts", "packages/agents/src/terminal-step.ts",
    ],
    e2e: SESSIONS, native: [...REAL_AGENTS, "pointer.linux"], live: "all",
    unit: ["apps/desktop/src/infrastructure/session/windows-link.test.ts"],
  },
  {
    why: "The line from a record's title to the site",
    sources: ["apps/desktop/src/renderer/{thread.tsx,connector.ts}"],
    e2e: [...LINE, "speed", "navigation", "pointer"], native: ["pointer.linux"], live: ["focus", "speed"],
  },
  {
    why: "The update bar and the restart question",
    sources: ["apps/desktop/src/renderer/{updates.tsx,leaving.tsx}"],
    e2e: ["update", "together", "session", "page", "realm", "pointer"], native: [...UPDATES, "pointer.linux"],
  },
  {
    why: "The Routines screen",
    sources: ["apps/desktop/src/renderer/routines.tsx"],
    e2e: ["presence", "routine-rows", "setup", "pointer"], native: ["presence", "presence.linux", "pointer.linux"], live: ["sites"],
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
      "apps/desktop/src/infrastructure/views/{page-script,page-finder,page-geometry,debugger,request-guard,site-world}.ts",
      "packages/contracts/src/page-actions.ts", "packages/products/src/{site-agent,member-only}.ts",
    ],
    e2e: PAGE, native: ["agents", "tabs"], live: ["agents", "speed", "deletes", "console", "focus"],
  },
  {
    why: "An agent's marks on a page",
    sources: ["apps/desktop/src/infrastructure/views/{mark-script,overlay}.ts"],
    e2e: ["marks", "speed", "page", ...LINE, ...SHOWN], live: ["focus", "speed"],
  },
  {
    why: "The sites' navigation contract and the router fallback",
    sources: ["apps/desktop/src/infrastructure/views/{navigation-script,site-navigation}.ts"],
    e2e: ["navigation", "speed", "focus", "metrics", "tabs", "page", "marks"], live: ["speed", "focus", "agents"],
  },
  {
    why: "Showing a record that changed, found by its address",
    sources: [
      "apps/desktop/src/application/reveal-change.ts", "packages/contracts/src/change.ts", "packages/products/src/{focus,plain-address}.ts",
      "packages/products/src/*/focus.ts",
    ],
    e2e: SHOWN, live: ["focus", "speed", "console", "metrics"],
  },
  {
    why: "The products' tools in a session, as the account on each site",
    sources: [
      "apps/desktop/src/application/{product-tools,compare,account-news}.ts", "apps/desktop/src/infrastructure/access/{catalogue-store,line-tools,product-line,product-source,site-access}.ts",
      "apps/desktop/src/presentation/{desk,product-desk,bridge}.ts", "packages/products/src/{tool-server,reads,account}.ts",
      "packages/products/src/*/reads.ts", "packages/products/src/fuseki/reference-code.ts", "packages/agents/src/{product-bridge,host}.ts",
    ],
    e2e: TOOLS, native: ["agents", "tabs", "install.linux"], live: ["console", "deletes", "agents", "focus", "speed", "metrics"],
  },
  {
    why: "The products' routines",
    sources: [
      "apps/desktop/src/infrastructure/access/product-routines.ts", "packages/products/src/{routines,next-time}.ts", "packages/products/src/*/routines.ts",
      "packages/contracts/src/device.ts",
    ],
    e2e: ["routine-rows", "presence", "pointer"], native: ["presence", "presence.linux"], live: ["sites"],
  },
  {
    why: "Installing the agents from their publishers and signing them in",
    sources: [
      "packages/agents/src/{claude-code,codex}/{install,auth,update}.ts", "packages/agents/src/{publisher,reviewed-install,platform-signature}.ts",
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
      "apps/desktop/src/infrastructure/{helper-link,helper-tool,login-registration}.ts", "packages/contracts/src/helper.ts",
    ],
    e2e: ["presence", "routine-rows", "update", "pointer"], native: HELPER,
  },
  {
    why: "Updates, their trial and the restart",
    sources: [
      "apps/desktop/src/application/{updates,restart}.ts", "apps/desktop/src/infrastructure/{updater,signed-releases,trial,bundle-store,running-programs}.ts",
      "apps/desktop/src/domain/versions.ts", "packages/contracts/src/{release,restart}.ts",
    ],
    e2e: ["update", "together", "session", "page", "realm", "pointer"], native: UPDATES,
  },
  {
    why: "Full screen",
    sources: ["apps/desktop/src/infrastructure/fullscreen.ts"],
    e2e: ["layout", "presence", "update", "pointer"], native: ["pointer.linux"],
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
    why: "The packages, their installers, signatures and removal",
    sources: [
      "packaging/{package,signing,layout,install,remove,release}.ts", "packaging/{windows,linux,macos}/**", "packaging/resources/**",
    ],
    e2e: ["update", "presence"], native: "all",
  },
  {
    why: "pnpm dev and its fake world, which the build leaves out of the program the tests run",
    sources: ["apps/desktop/src/infrastructure/dev-page.ts", "packaging/{dev,dev-e2e}.ts", "packaging/dev-hook.mjs", "tests/fixtures/dev-world.{ts,mjs}"],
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
    why: "This selection",
    sources: ["tests/affected/**"],
    unit: ["tests/affected/affected.test.ts"],
  },
  {
    why: "The test tools that find and press native windows",
    sources: ["tests/native/{windows.ts,window.ps1,wait-for.ps1,passing-windows.ps1,inactive-dialog.ps1}"],
    native: ["window"],
  },
]
