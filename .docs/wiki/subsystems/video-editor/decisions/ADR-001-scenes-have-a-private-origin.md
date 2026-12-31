# ADR-001. Give each scene a private origin and an explicit file map

**Status** Accepted

**Date** 2026-12-30

## Context

An agent's scene can load code, fonts, media and data by relative path. The code can also loop, crash or ask for resources outside its project. The signed-in page needs to keep drawing even if a scene fails.

## Decision

Open the scene in a hidden sandboxed renderer with an origin unique to the opening. Workbench serves only the page's explicit map through `kyiaku-scene` and gives the editor a private message port. The main process resolves member-scoped source and local media before handing over the port.

## Alternatives Considered

- Running the scene in the editor would put untrusted code in the signed-in renderer and share its event loop.
- Giving the renderer a disk directory would expose unrelated files and reveal local paths.
- A local HTTP server would need another access-control boundary and a listening port.

## Consequences

- A loop can be located and the window closed independently. The [checked editor link](../../../system-wide/decisions/ADR-002-benevox-pages-reach-this-computer-through-one-checked-link.md) remains the sole route to privileged operations.
- Each active renderer consumes memory. Workbench reclaims idle windows first and tells the page why the renderer ended. The page may have to draw it again.
- See [scene files and windows](../systems/scenes.md) for the controls and their limits.
