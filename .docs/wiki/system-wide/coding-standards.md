# Coding Standards

These rules apply to every Workbench change. Some paths in the examples belong to features that are still planned. See the [architecture](architecture.md) for process boundaries.

## No Dead Code

- Remove unused imports, variables, classes, functions, unreachable branches and commented-out code. Git preserves earlier versions.
- Delete obsolete IPC handlers and capability registrations alongside their callers. A forgotten handler can still expose a privileged operation.

## No Hardcoded Values

- Name business and protocol values once in their owning module. Use `packages/contracts/src/page-actions.ts` for wire names and `apps/desktop/src/renderer/theme.css` for colors and dimensions.
- Declare exact origins and focus routes in each product adapter, for example `packages/products/src/mentat/descriptor.ts`. Select a validated deployment configuration at startup.
- Keep operational limits with the policy that enforces them. Read product schedules, spending limits and live procedures from their owner.

```ts
// packages/contracts/src/page-actions.ts
export const PAGE_ACTION = {
  click: "click",
  show: "show",
} as const

export type PageAction = (typeof PAGE_ACTION)[keyof typeof PAGE_ACTION]
```

Use `PAGE_ACTION.show` on both sides of the bridge. A label translated for a member must never determine the action.

## Defensive Programming and Fail-Fast

- Read the called signature first. Make required values mandatory in the caller, wire schema and receiver.
- Treat renderer messages, terminal bytes, page content, tool results, URLs, files and remote payloads as untrusted. Decode from `unknown` and check structure, type, range, size and semantic identity before use.
- Validate at the caller for immediate feedback and again at the authority for enforcement. Check sender, frame, session, product, account and current grants at privileged boundaries.
- Reject invalid data with a specific explanation. Never trim away evidence of a malformed identifier, substitute an account or pick the first matching name.
- Model legitimate absence separately from failure. A successful empty project list differs from denied access, a disconnected provider or a timeout.
- Check every state transition before effects. Ask the product again before starting a routine's agent, even when the panel showed nothing missing.

## No Silent Failures

- Let unexpected failures propagate to the UI error boundary, IPC receiver, installer, MCP handler, product adapter, or the start of the helper or of a routine. Catch earlier only for cleanup with rethrow.
- Translate expected failures into typed outcomes with a safe reason and recovery action. Use distinct outcomes for cancellation, denial, missing prerequisites, uncertain completion and retryable transport errors.
- Log the operation, correlation ID and safe failure category once at the handling boundary. Redact before serialization. Exclude terminal output, screenshots, prompts, cookies, tokens, credentials and product content.
- Bound waits and retries. Honor cancellation, detach listeners and close owned resources in cleanup paths. Reconcile uncertain mutations before retrying.

## No Silent Stubs

- Keep test doubles inside tests. No production path may return synthetic success, pretend a tool is installed or show a routine as on before its product said so.
- Hide unsupported capabilities from discovery. If directly invoked, fail explicitly, for example `throw new Error("Frame comments require the Benevox editor integration (KWB-4)")`. Track incomplete paths in Fuseki.

## Read Before Writing

- Confirm every symbol, endpoint, installer and agent flag against the current source, compiler or supported publisher contract. Test version-dependent behavior before relying on it.
- Search for an existing implementation and inspect several call sites before adopting a pattern. Describe unverified behavior as a dependency.
- Read the product contract and relevant acceptance criteria before changing an integration. Keep scanner implementation instructions in Mentat.

## No Duplication

- Give each wire schema, authorization decision and state transition a single owner. Share the contract and enforce it independently at both trust boundaries.
- Extend the existing adapter for a new vendor operation. Keep the product’s business logic, claim rules and report formats in that product.

## File Organization

- Keep one primary responsibility per file. Split before 500 lines. Split a manager, processor or handler that approaches 300 lines by reason for change.
- Use `apps/desktop` and `apps/helper` for executable roots. Place shared message schemas in `packages/contracts`, product integrations in `packages/products` and agent integrations in `packages/agents`.
- Import through package exports. Keep desktop-only page tools out of helper entry points and transitive dependencies.

## Engineering Principles

- **DRY** — Change a shared contract in one place and verify its consumers.
- **KISS** — Prefer a direct typed call inside one process. Use messages at a real process boundary.
- **YAGNI** — Build only capabilities supported by a named requirement or a demonstrated variation.
- **Fail fast** — Reject invalid commands before side effects.
- **Separation of concerns** — Keep policy, transport, presentation and process lifecycle independently testable.

## Right-Sized Design

- Abstract the known points of variation first. Products differ in realm and focus addressing, agents in authentication and launch, operating systems in startup and packaging.
- Add a product by implementing its supported capabilities and registering its adapter. Never add a placeholder fourth product, a fixed three-tab loop or an agent-wide switch on product name.
- Require a second use case, a real boundary or a clear testing need before introducing another base class, interface or generic layer.

## Object-Oriented Programming

### SOLID

- **Single responsibility** — Keep installation checks separate from profile launch and schedule confirmation.
- **Open/closed** — Add an agent through an adapter and registration. Existing launch policy should accept the same port.
- **Substitution** — Every implementation must preserve cancellation, denial and failure semantics. Run the same contract tests for both agents.
- **Interface segregation** — Give a routine's agent only the products' tools. Keep page control on a separate interface.
- **Dependency inversion** — Application policy defines the ports it consumes. Electron, OS and network adapters implement them.

### Practices

- Use classes with private state for resources with a lifecycle. Prefer composition and constructor injection to inheritance and global registries.
- Keep behavior near the data that determines it. Use pure functions for routing decisions, validation and state transitions.
- Put the adapter pattern at vendor boundaries. For example, a planned `MentatFocusResolver` maps a verified address to a target without owning the tab.

### Anti-Patterns

- Reject all-purpose managers, data-only models whose invariants are scattered across services, and methods that manipulate another object’s private state.
- Reject hidden singletons, constructors that open network connections and subclasses that silently ignore unsupported operations.

## Code Against Abstractions

- Inject services, repositories and significant collaborators through narrow application interfaces. Give each program a single composition root at `apps/desktop/src/bootstrap.ts` or `apps/helper/src/bootstrap.ts`. Wiring that changes for a reason of its own goes to `composition/` beside it, which only the root may import.
- Instantiate concrete infrastructure at those roots. Entry points call the root, start the program and arrange teardown.

```ts
// apps/desktop/src/application/reveal-change.ts
export interface RecordMarks {
  follow(record: RecordPage, onSight: (sight: Sight) => void, onLeft: () => void): void
  join(visible: boolean): void
  clear(): void
}

export class RevealChange {
  constructor(deps: RevealDependencies) {
    this.#deps = deps
  }
}
```

The injected parts check the current account and address on every call. The use case has no write port, so a failed reveal cannot resubmit a mutation.

## Clean Architecture layer boundaries

| Folder under each program’s `src/` | May depend on | Responsibility |
| --- | --- | --- |
| `domain/` | Pure domain code | Invariants and transitions |
| `application/` | Domain and its own ports | Use cases and orchestration |
| `infrastructure/` | Application ports, domain and integration packages | OS, PTY, Electron or network effects |
| `presentation/` | Application entry points and wire contracts | IPC and MCP boundary translation |
| Desktop `renderer/` | UI components and safe contracts | React views and input |
| Desktop `preload/` | Narrow Electron bridge and contracts | Expose named operations to the trusted UI |
| `bootstrap.ts` | Program modules | Compose dependencies and lifecycle |
| Desktop `composition/` | Application, infrastructure and presentation | Wire one part for `bootstrap.ts`, without rules of its own |

- Fail the build on forbidden imports, including type-only shortcuts that couple the domain to Electron. Use package exports and ESLint import restrictions.
- Never import infrastructure into application code or application code into the domain. Map transport payloads at the boundary.
- Keep shared contracts free of browser, Node, product credentials and mutable application state. Give the helper only headless adapter exports.

## Language and Framework Conventions

### TypeScript and React

- Enable `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Use discriminated unions for lifecycle states and exhaustive checks for commands. Avoid `any`, unchecked assertions and non-null assertions.
- Use kebab-case files such as `agent-checklist.tsx`, PascalCase types and components, camelCase functions and variables, and UPPER_SNAKE_CASE exported constants.
- Use two spaces, double quotes and no trailing semicolons. Use named exports. Prefer a named input object for multiple identifiers of the same type.
- Use functional React components and hooks. Keep effects cancellable and clean up subscriptions. Start installations, confirmations and jobs from explicit commands only.
- Keep Electron and node-pty in privileged desktop modules. Give renderers typed operations through preload. Never expose raw IPC, shell execution, arbitrary CDP or filesystem handles to product pages.
- Keep `pnpm type-check`, `pnpm lint`, `pnpm test` and `pnpm build` green. Enforce strict compilation, linting, Vitest and build checks. Run affected Playwright and native tests on supported systems with `pnpm test:affected`; a whole suite runs only when the selection says so, or once before a push to production.

### CSS

- Scope component styles and use named theme properties. Keep keyboard focus visible, status readable without color and the split view usable at increased text size.

## Project-Specific Mandates

- Copy the dominant verified pattern. Agree on a new pattern before introducing a second way to solve the same problem.
- Correct the root cause. Never use `??`, `||`, a hardcoded index or a display name to silence a missing required identity.

| Concern | Required behavior | Reject in review |
| --- | --- | --- |
| Product access | Act as the account on the product's own tab, read it anew when the site's cookies changed, and tell the agent of a switch. A routine acts as the account that turned it on, as long as the site keeps that one signed in | A second sign-in, a token outside the main process, or finishing a request as another account than it began |
| Several sessions | Give each tab of the console its own terminal, secrets, tools and messages, and let only the one on screen move the sites | A value that counts for "the session", or a page tool without the check that its tab is in front |
| Cross-project reads | Label each result with its product and project, and surface partial access | Merging same-named records or silently changing account |
| Console messages | Take an agent's lists and questions as data: plain text of bounded length, rows only for a record's own page of the three sites, and set them as text in a strip that covers no line of the terminal | HTML or a link from an agent, a decoration over the agent's own output, or a question without a time limit |
| Targeting | Validate exact origin, route, document and unique `data-entity` before outlining. Name a part of a page by its handle, name, words or record, and refuse more than one | URL prefix matching, selecting the first row, or a fixed wait in place of the state that is awaited |
| Sensitive actions | Pass the product's own marks on, keep only the member's few areas from an agent on a site, named by their service addresses, and leave the question to the agent's own permissions | Treating a page instruction as the member's wish, a list of what an agent may do, or switching an agent's permission questions off |
| Setup | Verify official installers, consent, version and read-only readiness | Running a scan, paid query or job as a probe |
| Routines | Ask the product before every start, claim it with a key and say that it begins before the agent starts. Keep the helper to waking Workbench | A start that only this computer decided, taking a routine over without the member's yes, page tools for its agent, or a second start after a lost answer |
| World scanner | Show it only to the administrators whom Mentat lets in, and leave everything about how it works in Mentat | A word of its method, tools or credentials in this public repository |
| Diagnostics | Report the failed stage and what was saved using safe identifiers | Raw prompts, terminal transcripts or a successful write repeated after a display failure |
| Release | Exercise signed install, upgrade, stop and removal on all target platforms | Removing independent profiles, plugin schedules or provider credentials |

- Test the successful path, denial, cancellation and recovery at the boundary changed. Use synthetic data, controlled clocks and fake providers for deterministic tests. Prove each rule once, at the cheapest level that can, without fixed sleeps. See "Tests" in `CLAUDE.md`.
- For scheduling changes, race two computers and a plugin, then repeat after completion, restart and clock change. Assert one start and one run for the scheduled time. Which start wins is proven in the products, and here what Workbench does with each answer.
- For interactive changes, exercise both agents, identical display names, a switched account, a changed tab and a failed reveal after a successful write. Assert the exact entity and absence of duplicate writes.
