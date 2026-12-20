---
name: "Workbench desktop shell"
description: "Approved Focus workspace with the agent console on the left and the product website on the right."
colors:
  line: "#fa5d41"
  action: "#ca3923"
  action-hover: "#d33c25"
  action-border: "#ed563c"
  ink: "#fffcf6"
  accent: "#ff795c"
  focus: "#ff957d"
  success: "#a3dc69"
  base: "#141415"
  title: "#171716"
  bar: "#1f1f1e"
  selected: "#353331"
  site: "#151515"
  panel: "#1b1b1a"
  popup: "#232322"
  text: "#fff3dd"
  dim: "#e5d7c3"
  quiet: "#c8bdad"
  rule: "#393836"
  split: "#484642"
  strong: "#807567"
  hover: "#fff1ce0e"
  command: "#262528"
  saved: "#212e1f"
typography:
  title:
    fontFamily: "JetBrains, monospace"
    fontSize: "1.46em"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.035em"
  body:
    fontFamily: "JetBrains, monospace"
    fontSize: "clamp(0.895rem, 1.135vw, 1.14rem)"
    fontWeight: 400
    lineHeight: 1.48
    letterSpacing: "-0.013em"
  command:
    fontFamily: "JetBrains, monospace"
    fontSize: "1em"
    fontWeight: 500
    lineHeight: 1.48
  detail:
    fontFamily: "JetBrains, monospace"
    fontSize: "0.96em"
    fontWeight: 400
    lineHeight: 1.48
    letterSpacing: "-0.02em"
  choice:
    fontFamily: "JetBrains, monospace"
    fontSize: "1.06em"
    fontWeight: 500
    lineHeight: 1.48
  label:
    fontFamily: "BarlowSemi, \"Segoe UI\", sans-serif"
    fontSize: "clamp(16px, 1.12vw, 19px)"
    fontWeight: 500
    lineHeight: 1.4
  brand:
    fontFamily: "BarlowSemi, \"Segoe UI\", sans-serif"
    fontSize: "1.115em"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.012em"
  tab:
    fontFamily: "BarlowSemi, \"Segoe UI\", sans-serif"
    fontSize: "1.045em"
    fontWeight: 600
    lineHeight: 1.4
  menu:
    fontFamily: "BarlowSemi, \"Segoe UI\", sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.4
  status:
    fontFamily: "BarlowSemi, \"Segoe UI\", sans-serif"
    fontSize: "0.89em"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  button: "5px"
  navigation: "6px"
  approval: "8px"
  popup: "9px"
spacing:
  menu-inset: "5px"
  menu-offset: "6px"
  button-inset: "10px"
  navigation-inset: "12px"
  edge: "clamp(17px, 1.8vw, 32px)"
  choice-gap: "1.06em"
  approval-inset: "1.38em"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.ink}"
    typography: "{typography.choice}"
    rounded: "{rounded.button}"
    padding: "0 10px"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
  button-secondary:
    textColor: "{colors.text}"
    typography: "{typography.choice}"
    rounded: "{rounded.button}"
    padding: "0 10px"
  button-secondary-hover:
    backgroundColor: "{colors.hover}"
  button-toolbar:
    textColor: "{colors.dim}"
    rounded: "{rounded.button}"
    padding: "0 10px"
  button-toolbar-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.text}"
  navigation-selected:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.text}"
    rounded: "{rounded.navigation}"
    padding: "0 12px"
    height: "2em"
  product-tab-selected:
    backgroundColor: "{colors.site}"
    textColor: "{colors.text}"
    typography: "{typography.tab}"
    padding: "0 clamp(19px, 1.8vw, 32px)"
  popup:
    backgroundColor: "{colors.popup}"
    textColor: "{colors.text}"
    typography: "{typography.menu}"
    rounded: "{rounded.popup}"
    padding: "{spacing.menu-inset}"
  console-result:
    textColor: "{colors.text}"
    typography: "{typography.command}"
  console-result-hover:
    textColor: "{colors.accent}"
  approval:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.approval}"
    padding: "{spacing.approval-inset}"
  status:
    backgroundColor: "{colors.title}"
    textColor: "{colors.dim}"
    typography: "{typography.status}"
    height: "44px"
---

# Design System: Workbench desktop shell

## Overview

**Creative North Star** “Focus”

The left pane tells you what the agent changed. The right pane shows the record on the product’s website. Follow a thin vermilion line from the saved title to the same title on the page, then decide in the console whether to publish.

Focus is the approved desktop design for Workbench. A red K identifies the shell. Product tabs sit above the website only. Each site keeps its own controls, typography and layout. The offline mock simulates all actions locally.

**Key Characteristics**

- Two permanent panes with independent scrolling.
- A warm neutral frame, shallow menus and a monospace console.
- One saved result, one matching record and one approval message.

[Open Focus](.impeccable/mocks/approved/workbench/index.html) · [Screenshot](.impeccable/mocks/approved/workbench/shots/workspace-ready.png) · [Shell styles](.impeccable/mocks/approved/workbench/source/apps/desktop/src/renderer/theme.css) · [KWB-2](https://fuseki.dev/dashboard/items/KWB-2)

## Colors

Focus uses warm ivory on a charcoal frame. The website can change its own theme independently.

### Primary

**Vermilion** marks the saved title, the connecting line, the record outline, the active tab’s top edge and the waiting dot. **Publish red** fills the consequential action, with porcelain lettering and a brighter edge. Coral accents the active Workspace icon and the result on hover. The keyboard focus ring uses a separate peach tone.

**The Single Line Rule.** Draw one vermilion hairline only when both the console result and its unique matching website record are visible.

### Secondary

Focus marks a saved result with a spring green check and moss background. A green dot also accompanies the ready label.

### Neutral

Warm carbon and bone give the console its contrast. Use dim text for supporting details and quiet text for source names beneath each operation. The title and status bars share a background. Focus blends the agent toolbar into the console, with a separate charcoal command. A fine static grain softens the dark frame and stops at the website. Fine rules separate rows, a stronger divider separates the panes and the strongest border encloses the approval.

## Typography

Barlow Semi Condensed, bundled as `BarlowSemi`, with Segoe UI and sans-serif fallbacks labels the window. JetBrains Mono, bundled as `JetBrains` with a monospace fallback, carries the transcript and decision. The shell uses tabular numbers.

- **Window labels** use medium weight. The wordmark, selected Workspace item, agent and selected product use semibold.
- **Terminal output** uses regular weight with medium commands and linked titles. At desktop widths of 1280px and up, the terminal size follows `clamp(.925rem, 1.135vw, 1.15rem)`. Operations use a 23px line height and source details use 21px.
- **Approval** uses a medium question (1.46em), quieter details (0.96em) and medium choices (1.06em), all sized from the terminal. Larger terminal text increases the base by 20%.

**The Console Rule.** Keep the question, context and choices in the same monospace family as the transcript. Enlarge them with the terminal text setting.

## Layout

The title bar spans the window. Beneath it the console stays left and the website fills the right. Their toolbars share a baseline and height. The console status strip (44px) stops at the divider. The website occupies its full remaining height.

The console width follows `clamp(436px, 36vw, 740px)`. The title bar ranges from 49px to 60px and the toolbars from 46px to 54px. Console gutters scale from 17px to 32px. The transcript can adjust its vertical spacing to align the result with a visible table row.

| Window width | Console width | Adjustment |
| --- | --- | --- |
| Up to 1120px | 40vw | Use 14px gutters and tighter navigation. |
| Up to 940px | 43vw | Keep the K mark and hide the wordmark. |
| Up to 745px | 46vw | Use 10px gutters, icon tabs and stacked choices. A console lower than 47 of its letters keeps the choices side by side. |
| Up to 560px | 47vw | Let the command wrap and reduce transcript indentation. |

At heights up to 775px, reduce the gap before the approval and tighten its padding. Both panes stay side by side even in the narrowest preview.

## Elevation & Depth

The frame uses changes in tone and single-pixel dividers. A selected product tab sits directly above the website and carries an inset top edge (2px). A menu opens just below its trigger (6px) with a soft shadow (`0 10px 24px #0003`). When motion is allowed, it moves down 3px and fades in over 140ms. Reduced motion skips the animation.

**The Menu Rule.** Reserve the outer shadow for open menus. Keep the approval in the flow of the console.

## Shapes

Keep panes, product tabs and command backgrounds square. Buttons have small corners (5px), with a slightly softer selection in the top navigation (6px). The approval (8px) and menus (9px) have the broadest corners. Small round dots accompany operations and session states.

## Components

### Window navigation

Place Workspace, Routines and Settings beside the red K and wordmark. Give Workspace a shallow selected fill and accent icon. Hover and expanded controls use a translucent wash. Escape closes an open menu and returns focus to its trigger.

### Product tabs

Place each product mark and label in the right toolbar. The selected tab takes the shell’s active surface and a vermilion top edge. Keep accessible names when space hides labels. Website actions such as Review video sit at the far right of this same toolbar.

When the agent was never connected to the product on screen, one slim row under the tabs says so, with an outlined **Connect** and a plain **Not now**. The website starts below it.

### Console result and line

Show the saved state with a check mark above the underlined result. Selecting the title reveals the record. Start the line (1px) just beyond that title, cross the divider and meet the outlined record at its left midpoint. Bend at the divider if the endpoints differ in height. Preserve pointer access through the line.

In this local sample, the target can be a row, list item or article. Its inset outline and title underline use the line color. Recalculate on scroll and resize. Hide the connector when either end leaves view, a filter list opens or the unique match disappears.

### Publication approval

Place one bordered message below the result and divider. It takes its room first. The list of results then shows about one result, and the terminal gets the rest. In a very low window the terminal shrinks to one row and then the question scrolls, so at least one line of the last result’s title stays in view. Pair a lock icon with the question, then identify the channel, audience and revision. Give **Keep draft** and **Publish now** equal width. Outline the first and fill the second. Brighten the fill on hover. Use a 2px focus ring with a 3px outer offset on these choices.

When the draft is unavailable, dim the disabled publish button and explain how to reload. Keep the draft choice available. After a decision, replace the message in place with the outcome and replay control. The status strip switches from waiting to ready.

Deletes use the same message. Ask `Delete “{title}”?`, then name the product, project, code and revision, the account, and what goes with the record. **Cancel** is outlined and **Delete** filled. The outcome stays until the member closes it. A long title is cut after three lines, so the facts and both choices stay in view. Where the window is too small for that, the message scrolls and **Delete** waits until the member read to the end. Settings and Routines show one line under the title bar while a question waits, with a button to Workspace. The same place says what closing the window or a restart for an update would end, with **Close now** or **Restart now** filled and the way back outlined. Its buttons stand beside the words, and below them up to 745px. While it is open in the narrowest window with larger text, the question scrolls. F6 moves the keyboard from the terminal to the message, and Escape cancels.

## Do's and Don'ts

### Do

- **Do** keep product tabs and website controls entirely to the right of the divider.
- **Do** pair saved, waiting and ready colors with words. Keep a visible keyboard focus ring.
- **Do** use the same record title at both ends of the line and leave the website usable.

### Don't

- **Don't** add a third pane, a second approval or an illustration to this shell.
- **Don't** draw a line to a tab, an approximate match or a fixed screen coordinate.
- **Don't** apply Workbench tokens to a product’s forms, badges, tables or navigation.
