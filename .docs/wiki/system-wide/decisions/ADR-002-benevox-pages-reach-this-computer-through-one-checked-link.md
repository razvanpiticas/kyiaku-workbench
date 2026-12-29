# ADR-002: Benevox's pages reach this computer through one checked link

**Status**: Accepted
**Date**: 2026-12-24
**Story**: BEN-20

## Context
- Benevox's video editor is a page of its site, and it needs recordings, words and finished files of this computer. Until now no page of a site got anything of Workbench.
- Recordings are large and private. None of their pictures and sounds, and no path, may leave the computer.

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

## Added on 28 December 2026, with BEN-24
The link stands as it was decided. A video can now wear the look of an organisation, whose files (logos, graphics, sounds, an intro) are kept at Benevox and not on a computer. Two things follow.

- **Files come in by the link too.** A project on another computer needs the files of its look there. The page has the sign-in and streams each one to `kyiaku-media://`, at `look-file`, with its name, its fingerprint and its size (ability `looks`). Workbench gives it its place only when both are right. It holds no address and no access for that, and no file goes the other way: what the member adds to a look, the page sends itself, from a file that the member chose there.
- **Some decisions on a page are the member's alone.** An agent can click on a page as the member does. So Workbench stops its requests that change how the agents work, say that a font may be used, or decide what a look keeps, as it stopped payments and invitations before. It knows them by their addresses (`memberOnly` of the product). A page must send such a request only at the press, and never again by itself: a stopped one looks like no internet, and sent later it would pass as the member's.

**Turned down for it**
- **Workbench fetches the files with the member's token**: a second way to Benevox's files beside the page's, for nothing that the page can't do.
- **A token of its own for agents on the page**: the site can't tell who clicked, only Workbench can.

**What it costs**
- Up to 10 GB of files of looks on the disk, where the longest unused go first.
- Every new address of that kind has to be named here before the page that uses it is published.
