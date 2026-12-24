# ADR-002: Benevox's pages reach this computer through one checked link

**Status**: Accepted
**Date**: 2026-12-24
**Story**: BEN-20

## Context
- Benevox's video editor is a page of its site, and it needs recordings, words and finished files of this computer. Until now no page of a site got anything of Workbench.
- Recordings are large and private. No picture, sound or path may leave the computer.

## Decision
- Workbench gives the view of the one product that edits videos a preload with one frozen object, `window.kyiakuEditor`: a version, questions with answers, and events, all as text. Only the main frame of the product's own origin is answered, while the product confirms the member.
- Bytes go another way: `kyiaku-media://`, answered by Workbench alone, with a key for each page.
- Both repositories hold the contract as the same file of examples. What is added comes as an ability.

## Alternatives Considered
- **Events in the page, as the navigation contract has**: the preload is the only place that can read a dropped file's path, and those events go from Workbench to the page only.
- **Questions over the media address**: Workbench could tell the page nothing that it didn't ask for.
- **A web server on this computer, or `file://`**: any program or page could try a port. Electron names who asks a scheme of its own, and no page can forge that.
- **Trust in the preload**: the main process asks again who is asking, as it does for its own window.

## Consequences
- Pro: every other site, frame, sign-in page and browser has nothing to try.
- Pro: an older page works with a newer Workbench, and the page tells an older Workbench by the missing object.
- Con: a change of the contract is made in two repositories, and Workbench is released first.
- Con: a content policy on Benevox's site has to name `kyiaku-media:`, because `*` doesn't cover it.
