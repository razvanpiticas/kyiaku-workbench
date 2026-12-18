# Engineering Wiki

Start with the question you need to answer. Read the system guide first and open a subsystem guide only when the change reaches it.

## Directory Structure

The tree shows where each kind of document belongs. Subsystem folders and decision records appear when first mapped.

```text
.docs/wiki/
|-- wiki-readme.md              # Entry point
|-- system-wide/
|   |-- structure.md            # Layout and subsystem index
|   |-- architecture.md         # Context, subsystems, flows and stack
|   |-- testing.md              # Test runner and patterns
|   |-- coding-standards.md     # Mandatory code rules
|   |-- tech-debt-index.md      # Known technical debt
|   `-- decisions/              # System decisions
`-- subsystems/[subsystem-name]/
    |-- structure.md            # Where to add code
    |-- architecture.md         # Components and internal flows
    |-- systems/                # How a capability works
    |-- patterns/               # Reusable implementation patterns
    |-- cross-cutting/          # Shared concerns
    |-- guides/                 # Step-by-step tasks
    |-- walkthroughs/           # Detailed flows
    `-- decisions/              # Subsystem decisions
```

## Document Types

| Document | Question | Fuseki skill |
| --- | --- | --- |
| `system-wide/*.md` | What applies across the repository? | `map-system`, `coding-standards` |
| Subsystem structure and architecture | Where does this code live and how does it interact? | `map-subsystem` |
| `systems/`, `cross-cutting/` | How does this capability or shared concern work? | `map-sys-doc`, `map-cross-cutting` |
| `patterns/`, `guides/` | How should I implement or repeat this task? | `map-pattern`, `map-guide` |
| `walkthroughs/` | What happens step by step? | `map-walkthrough` |
| `decisions/` | Why was this approach chosen? | `map-decision` |

## How to Use This Wiki

- For scope and the original acceptance criteria, start with the [delivery plan](../product/delivery-plan.md).
- For onboarding, read the [planned architecture](system-wide/architecture.md), then the relevant subsystem guide and walkthrough.
- For implementation, check the [coding standards](system-wide/coding-standards.md), [structure](system-wide/structure.md), decisions, patterns and guides.
- For verification, check [testing](system-wide/testing.md). Empty sections in the structure and testing guides indicate that there is no implementation to map yet.
- Agents should load only the pages that answer the current question.

## Creating New Wiki Documents

- Update an existing topic in place. Keep story history in Fuseki.
- Use kebab-case filenames and `ADR-NNN-slug.md` for decision records.
- Use short bullets, `path:Symbol` for code, Mermaid for flows and ASCII for directory trees.

## Keeping the Wiki Current

- Use `map-story` after a story and update the system guides when boundaries or test practices change.
- Supersede an accepted decision with a new record. Preserve the original.
- Update the index below when a subsystem is mapped, renamed or removed.

## Subsystems

No implemented subsystems have been mapped.
