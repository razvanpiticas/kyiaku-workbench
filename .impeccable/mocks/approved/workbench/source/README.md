# Workbench · Focus

[Open the standalone mock](../index.html) · [Desktop screenshot](../shots/workspace-ready.png) · [All captures](../shots/) · [Model](../model.md)

Focus is the approved desktop workspace mock for [KWB-2](https://fuseki.dev/dashboard/items/KWB-2). It shows a member deciding whether to publish a video. A single line connects the console result to the matching record on the website. Created with Fuseki Create Mocks, Shipped v1.

## How to view it

Open `../index.html` in a desktop browser. It includes the scripts, fonts, icons and styles. No server, site session, terminal, agent, account, video file or network connection is required. Try the underlined result, Review video, Keep draft and Publish now. Replay returns to the pending decision. Switch products using the buttons above the website. Settings changes terminal text size. The website has its own theme control. Sample data changes the simulated site response. All state is temporary.

## Build and check

Run in this directory with pnpm, Node 24, Python 3 and installed Microsoft Edge. The repository has no production renderer or toolchain yet. The preview has its own dependencies. Rebuilding requires the Kyiaku, Mentat and Benevox repositories alongside this one and the Benevox web client's installed dependencies. Opening the built file does not.

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm serve
```

In a second terminal in this directory run the following. Stop the local server with Ctrl+C after the run.

```powershell
pnpm shots
```

The check command runs a declaration build with Benevox's own compiler settings, strict TypeScript for the mock, ESLint and the offline build. Site declarations go in the ignored local .site-types directory. The local test server uses http://127.0.0.1:58731/ and the screenshot script also verifies the file URL. Override MOCK_URL and BROWSER_CHANNEL for another test installation. The screenshot script checks the relative position of the panes and the single connector, the four desktop viewports and a 390 px stress case, site interactions, sample data states, approval and replay, and local navigation. Focus captures are under [shots](../shots/).

## What is real

- The K mark comes from `kyiaku/src/Web/kyiaku-web/app/icon.svg`. Mentat supplies its own mark and JetBrains Mono and Barlow Semi Condensed files. The other two tab marks follow the selected sketches. Lucide supplies controls. The website uses Geist from Fontsource.
- The mock imports Benevox's actual VideoTable, VideoFilters, StudioPageHeader, StateBadge, controls, route builder, production vocabulary and global styling from `benevox/src/clients/web`. They run in a separate inline document so website styles and breakpoints remain independent. That document holds only bundled sample code. There are no raster illustrations or screenshot backgrounds.
- `apps/desktop/src/renderer` contains the approved shell design. `preview/launch.ts` supplies example data and shared sample types. `preview/site.tsx` simulates navigation, account, simple details, filters, a board, new-video form and pagination. `preview/link.tsx` replaces Next routing for the offline file. Mentat and Fuseki show short sample source excerpts only. The approval, agent transcript, mock routine and sign-in state are illustrative. No video playback is included.
- The actual desktop host will load the products' signed-in websites in isolated views. This local preview can inspect its own inline document to align the connector. Never give the desktop renderer that access to an external site. The real host must validate origin, page, grant, unique entity and revision. Approval belongs to trusted host UI and must be bound to the exact action.

## Sample records and design decisions

The simulated member is Alex Morgan. Mentat and Fuseki supply the fictional Workbench source records “Solo developers launching their first SaaS” and “First launch setup”. The example Kyiaku channel, titles, dates, revision, descriptions, public YouTube destination and statuses are invented to show a decision. All twelve titles and stages are enumerated in `examples` in [launch.ts](preview/launch.ts). The long case appends “Weekly development log” numbers 13 through 4000. A new video exists only for this simulated page. The example nightly distiller at 02:00 never schedules work.

The mock defaults to Codex, a 36% console and the Benevox table with its site navigation collapsed. Compact menus preserve the two panes. The status strip ends at the console divider. One approval for revision 3 doubles as the sample of a trusted decision. A matching row gets a thin outline and underline. If either endpoint leaves the viewport, or the site or record changes, the connector disappears. On very narrow layouts the connector may bend at the divider to reach the site's responsive card. The mock preserves left and right order at every width.

The first independent reading recognized the relationship but found the offline status and publication target ambiguous. The revised chrome says “Offline mock”, identifies YouTube in the question and offers Review video to inspect the saved description. A second reading identified both the destination and the simulated outcome. A real release would still need a playable video and product readiness checks.

To add a preview state, extend the typed scenarios in `preview/launch.ts`, handle it inside `preview/site.tsx` and test it in `check.mjs`. Additional website previews belong behind the product picker in the right pane. Keep product-owned screens out of the shell. Record changes to the 42 values covered in [model.md](../model.md).
