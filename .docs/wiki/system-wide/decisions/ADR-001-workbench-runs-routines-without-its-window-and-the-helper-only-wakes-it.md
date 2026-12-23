# ADR-001: Workbench runs routines without its window, and the helper only wakes it

**Status**: Accepted
**Date**: 2026-12-22
**Story**: KWB-9

## Context
- A routine has to run at its time while Workbench's window is closed. That needs the member's sign-in on the product's site, whose cookies Chromium keeps and whose token stays in Workbench's main process.
- The products decide what is due and allow one start of it. Something on the computer has to ask them and start the agent.

## Decision
- The desktop program works in two parts: `createCore` without a window, `openWindow` beside it. One process holds the sites' cookies at any moment.
- The helper starts that program with `--background` at the time in `helper/wake.json`. It ends by itself once nothing runs or waits.

## Alternatives Considered
- **The helper asks the products and starts the agents**: two processes on one sign-in renew it against each other, or the token leaves the main process.
- **Workbench stays open all day without a window**: 104 to 106 MB, against 0.4 to 0.5 seconds of processor time for a start every 4 minutes (Windows, Electron 45.8.2).
- **One entry in the system's scheduler for each routine**: it can't tell what was missed, and every change of a schedule has to reach every computer.
- **A new request in the helper's conversation**: a file needs no new protocol, and is still there after a restart or a sleep.

## Consequences
- Pro: the helper stays small, knows no routine and holds no access.
- Pro: a run with and without the window goes the same way.
- Con: a whole Workbench starts every 4 minutes while a routine is on here.
- Con: every part has to say whether it needs the window.
