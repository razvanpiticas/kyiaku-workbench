# ADR-004: A request of a page goes into an agent's tab by the member's press alone

**Status**: Accepted
**Date**: 2026-12-27
**Story**: BEN-23

## Context
- Benevox's page has requests for the member's agent, which runs in a tab of Workbench's console. Until now only the member's own keys went into a tab, and no page could steer an agent.
- An agent in a tab has the member's files and programs. Whoever can type to it can do much.
- Neither agent has a settled way for another program to hand it words as the member's own.

## Decision
- The link of [ADR-002](ADR-002-benevox-pages-reach-this-computer-through-one-checked-link.md) gets the ability `agents`. `agents.send`, `agents.start` and `agents.stop` are answered only right after a press of the member: the preload asks the browser (`navigator.userActivation`), and `EditorLinkDesk` asks the view's `RequestGuard` that no agent used the page last.
- `AgentTabs` types one line of at most 900 letters (500 until December 28, 2026) and then Enter. `requestWordsSchema` refuses a line break, a control character, a change of the text's direction, and a command of the agent.
- A tab gets it only while its agent rests and its line holds nothing of the member. The page hears which agents are open, which are free and whether a line holds text, never what stands in a tab.
- To stop, Escape goes into the tab, and `LineTools` refuses every later call of that work, whatever the agent does.

## Alternatives Considered
- **Channels, mods or the messages between sessions of Claude Code, and `codex queue`**: they are a preview, need a sign-in or a switch with a question of its own, or tell the agent that the words aren't the member's. A pasted line is what a member does.
- **Ctrl+C to stop**: at rest, the first one clears the line of Claude Code and a second one ends it. In Codex a second one ends it too.
- **Trust in the page, without a press**: a fault in the site, or an agent that clicks there, could then steer another agent.
- **A question of Workbench before every request**: the member has just pressed the button that says so.

## Consequences
- Pro: the member sees each request in the tab, in words that they could have typed.
- Pro: nothing is installed in the member's profile of either agent.
- Con: it rests on how each agent draws its line and takes a paste. What both do was [tried](../architecture.md#tried-with-both-agents), and `tests/native/handing.spec.ts` belongs to every new version of either. A line that can't be read counts as holding text once the member typed.
- Con: a request without a press needs a consent of its own.
- Con: an agent in a tab of WSL gets none, because it has none of Workbench's tools.
