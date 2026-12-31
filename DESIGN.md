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
  faint: "#968f86"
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
    fontSize: "clamp(0.82rem, 0.98vw, 1rem)"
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
  popup: "9px"
spacing:
  menu-inset: "5px"
  menu-offset: "6px"
  button-inset: "10px"
  navigation-inset: "12px"
  edge: "clamp(17px, 1.8vw, 32px)"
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
  status:
    backgroundColor: "{colors.title}"
    textColor: "{colors.dim}"
    typography: "{typography.status}"
    height: "44px"
---

# Design System: Workbench desktop shell

## Overview

**Creative North Star** “Focus”

The left pane tells you what the agent changed. The right pane shows the record on the product’s website. Follow a thin vermilion line from the saved title to the same title on the page.

Focus is the approved desktop design for Workbench. A red K identifies the shell. Product tabs sit above the website only. Each site keeps its own controls, typography and layout. The offline mock simulates all actions locally. Its publish question isn’t part of Workbench: the agent asks its own questions in the terminal.

**Key Characteristics**

- Two permanent panes with independent scrolling.
- A warm neutral frame, shallow menus and a monospace console.
- One saved result and one matching record.

[Open Focus](.impeccable/mocks/approved/workbench/index.html) · [Screenshot](.impeccable/mocks/approved/workbench/shots/workspace-ready.png) · [Shell styles](.impeccable/mocks/approved/workbench/source/apps/desktop/src/renderer/theme.css) · [KWB-2](https://fuseki.dev/dashboard/items/KWB-2)

## Colors

Focus uses warm ivory on a charcoal frame. The website can change its own theme independently.

### Primary

**Vermilion** marks the saved title, the connecting line, the record outline, the active tab’s top edge and the waiting dot. **Action red** fills the consequential action, with porcelain lettering and a brighter edge. Coral accents the active Workspace icon and the result on hover. The keyboard focus ring uses a separate peach tone.

**The Single Line Rule.** Draw one vermilion hairline only when both the console result and its unique matching website record are visible.

### Secondary

Focus marks a saved change with a moss background and a pill in spring green. A green dot also accompanies the ready label.

### Neutral

Warm carbon and bone give the console its contrast. Use dim text for supporting details and quiet text for source names beneath each operation. The title and status bars share a background. The console’s tabs share the bar of the product tabs, and the selected one blends into the console. A fine static grain softens the dark frame and stops at the website. Fine rules separate rows, a stronger divider separates the panes and the strongest border outlines secondary buttons.

## Typography

Barlow Semi Condensed, bundled as `BarlowSemi`, with Segoe UI and sans-serif fallbacks labels the window. JetBrains Mono, bundled as `JetBrains` with a monospace fallback, carries the transcript. The shell uses tabular numbers.

- **Window labels** use medium weight. The wordmark, selected Workspace item, selected session and selected product use semibold.
- **Terminal output** uses regular weight with medium commands and linked titles. At desktop widths of 1280px and up, the terminal size follows `clamp(.82rem, .98vw, 1rem)`, about 16px at most (the owner found 18px too big on a wide window). Operations use a 23px line height and source details use 21px.
- **Terminal text size** has five steps in Console options, under a **Text size** heading, shown as one choice with the current step marked; Smallest is the default (arrow keys, Home and End move it): Smallest 0.85, Smaller 0.92, Standard 1, Larger 1.15 and Largest 1.3 of the standard size. The step scales the terminal and everything in the console that followed the old Larger switch, through `--text-scale` on `#workbench` (`data-text-size`).

## Layout

The title bar spans the window. Beneath it the console stays left and the website fills the right. Their toolbars share a baseline and height. The console status strip (44px) stops at the divider. It names the state of the agent on screen and how many sites the member is signed in to, such as **Signed in to 2 of 3 sites**. The website occupies its full remaining height.

The console width follows `clamp(436px, 36vw, 740px)`. The title bar ranges from 49px to 60px and the toolbars from 46px to 54px. Console gutters scale from 17px to 32px. The transcript can adjust its vertical spacing to align the result with a visible table row.

| Window width | Console width | Adjustment |
| --- | --- | --- |
| Up to 1120px | 40vw | Use 14px gutters and tighter navigation. |
| Up to 940px | 43vw | Keep the K mark and hide the wordmark. |
| Up to 745px | 46vw | Use 10px gutters and icon tabs. |
| Up to 560px | 47vw | Let the command wrap and reduce transcript indentation. |

Both panes stay side by side even in the narrowest preview.

## Elevation & Depth

The frame uses changes in tone and single-pixel dividers. A selected product tab sits directly above the website and carries an inset top edge (2px). A menu opens just below its trigger (6px) with a soft shadow (`0 10px 24px #0003`). When motion is allowed, it moves down 3px and fades in over 140ms. Reduced motion skips the animation.

**The Menu Rule.** Reserve the outer shadow for open menus.

## Shapes

Keep panes, product tabs and command backgrounds square. Buttons have small corners (5px), with a slightly softer selection in the top navigation (6px). Menus (9px) have the broadest corners. Small round dots accompany operations and session states.

## Components

### Window navigation

Place Workspace, Routines and Settings beside the red K and wordmark. Give Workspace a shallow selected fill and accent icon. Hover and expanded controls use a translucent wash. Escape closes an open menu and returns focus to its trigger.

### Product tabs

Place each product mark and label in the right toolbar. All products are always there, with no button to add one. A product without a sign-in has a gray mark and label (`faint`) and opens its own public page. It takes its colors as soon as the member is signed in there. The selected tab takes the shell’s active surface and a vermilion top edge. Keep accessible names when space hides labels. Website actions such as Review video sit at the far right of this same toolbar.

In Settings each product has one row, the same for both agents: the account on its tab, **Signed in** with the green dot or **Signed out**, and an outlined **Open** or **Sign in**.

### Console tabs

Each session has a tab in the left toolbar, built like the product tabs: a mark, the name of its folder and a button to close it. The selected one takes the console’s surface and the vermilion top edge. Claude Code has an asterisk in soft coral, Codex a hexagon and a shell the terminal mark. Tabs scroll sideways once they don’t fit, and the selected one stays in view whole. A tab shrinks no further than its mark, its close button and the first four letters of its folder with "…", so tabs in other folders stay apart. The strip shows no scroll bar, so while any tab is cut off a narrow chevron button stands at each end of it with the number of tabs cut off on its side, and is named for them, such as **2 more tabs after**. A press brings the next one into view. The button of a side with none is disabled and shows no number. At 560px and less the tabs' words are a little smaller, a tab keeps three letters, its activity sign sits on the corner of its mark, and the chevrons are 16px wide.

A small round mark after the name says what happens in a tab: a turning ring while the agent works, vermilion when it needs an answer, green when it changed something and hollow when it ended. The last two go as soon as the member looks at the tab. The name of the tab for a pointer or a screen reader says the same in words.

The plus after the last tab opens a list with the last folders and **Other folder…** above, and the agents and shells below. Choosing an agent or a shell opens the tab at once. A folder picked with **Other folder…** comes back chosen in the list, which opens again after the system's folder window. Before any folder was used, the list offers **Workbench**, a folder of that name in the member's home. Without any tab the same list stands in the console under **Open a tab**.

Closing a tab whose agent is at work asks in a line above the console, with **Close tab** filled and **Keep it open** outlined.

### Console messages

What the agent puts into the console stands as cards in a strip at the foot of the terminal, directly under the agent's input, above the status strip. It takes no row of the terminal and covers none of its text. The newest card is at the bottom and comes into view by itself, unless the member scrolled the strip away. The strip takes at most 20em or 40% of the console, and gives way before the terminal does.

Only the newest card is whole. Every older one is a single line (`panel`, the same border): a list shows its title and "2 records" at the right in `quiet`, a change its code, title and verb pill, an answered question the question and the chosen answer as a pill, or **No answer**. The line is a button: a press or Enter opens the card whole, and its first line (the list's header, the question) folds it again. A question that waits and the card of the outlined record stay whole.

A card (`panel`, 1px `split` border, 7px corners) is one of three kinds, as in the approved picture (`contracts/console-messages.png` of KWB-5):

- **List** — a header in `quiet` with the title and a short summary at the right, then one row for each record: its code in JetBrains at 84%, its title in one line that ends in an ellipsis, and its state as a pill (20px corners, `split` border).
- **Change** — one row of the same kind for a record that the product confirmed, on the moss `saved` background, with the product's own verb in a spring green pill. A record that was only shown has no pill. The product's name stands in place of a code that members don't use.
- **Question** — the question in `text` at 110%, then up to four buttons side by side. The first is filled until the member answers, and then the chosen one is. A word below says that the agent has the answer or no longer waits for one.

A row is one button whose name is the record's title. Its code, state and what was saved are its description and its pointer hint. Below a row stands why its record can't be seen, or **Opening…**. At 300px and less a row puts its code and state on one line and its title on the next. **F6** moves the keyboard from the terminal to the messages and back, and Escape goes back too. While a question waits, the status strip names **F6** beside **needs an answer**, and the tab carries the vermilion mark.

### Console result and line

Selecting a row reveals the record. The row of the outlined record has its title underlined in the line color. Start the line (1px) beyond the right edge of that row, at the height of its title, cross the divider and meet the outlined record at its left midpoint. Bend at the divider if the endpoints differ in height. Preserve pointer access through the line.

In this local sample, the target can be a row, list item or article. Its inset outline and title underline use the line color. Recalculate on scroll and resize. Hide the connector when either end leaves view, a filter list opens or the unique match disappears.

An agent's marks use the same vermilion and no line to the console: a highlight fills the words at 22% opacity, an underline (2px) runs one pixel below them, and an outline (2px) draws around the whole part. Like the record's outline they lie above the site, take no clicks, stop where something of the site covers them and follow scrolling and layout.

### Routines

The page answers three questions in this order: does this computer run routines, does anything need me, and what does each project have.

- **Right now** — What needs the member and what runs, of every product, in one panel (`panel`, 1px `split` border, 7px corners) above the tabs. Each line names the routine, the product with the project, and the state, and leads to the row. Without either, the panel isn't there. Up to five lines stand open, and of more the first four with **Show 3 more**.
- **Tabs** — One for each product that can have routines, in the order Mentat, Benevox, Fuseki. They look like the product tabs. Under the name a second line says the most urgent thing in words: **2 need you · 1 running**, **Signed out**, **Couldn’t load**, **7 on here**, **7 paused** or **None on here**.
- **Projects** — In a tab each project has its name on the left with **Mentat project** in `quiet` under it, because a project may have the name of a product. Its routines stand on the right with their own name only. What belongs to no project comes last under **General**. A rule separates projects, and none separates routines.
- **Row** — Tick, name, schedule, state and button stand in the same columns in every row. A second line says the next time and what came of the last run. A routine that is off is in `quiet` with a fainter button and takes one line, because it has no next time. Only a run that it had, or the projects that it works on, add a second.
- **Dots** — Vermilion needs the member, a turning green ring runs, green is on and hollow is everything else. A failed last run has the vermilion dot before its words while the routine is on here. The words beside it always say the same.

Up to 940px a project's name stands above its routines. Up to 745px the state, schedule and times stand below a routine's name, and the tabs share the width.

### Messages of the window

One line under the title bar, the same on every screen, says what a restart for an update would end, with **Restart now** filled and **Not now** outlined. Its buttons stand beside the words, and below them up to 745px. The question takes the keyboard on **Not now**, Escape answers it the same way, and the keyboard goes back to **Restart**.

## Do's and Don'ts

### Do

- **Do** keep product tabs and website controls entirely to the right of the divider.
- **Do** pair saved, waiting and ready colors with words. Keep a visible keyboard focus ring.
- **Do** use the same record title at both ends of the line and leave the website usable.

### Don't

- **Don't** add a third pane or an illustration to this shell.
- **Don't** draw a line to a tab, an approximate match or a fixed screen coordinate.
- **Don't** apply Workbench tokens to a product’s forms, badges, tables or navigation.
