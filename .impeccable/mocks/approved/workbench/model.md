# Model of Workbench

- **Rests on** a new desktop preview model with existing Benevox video and filter types.
- **Mocks** the approved Focus workspace for [KWB-2](https://fuseki.dev/dashboard/items/KWB-2). Follow a console result to a signed-in website and review a simulated publication.

## Types

The sample adapter lives in `source/preview/launch.ts`. The control tables name React state and fixed scenario copy. They describe the offline mock. The video type belongs to the website and never becomes a Workbench service contract. All records and account data are illustrative.

### SiteView (new)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| product | Product | Yes | Mentat, Fuseki, Benevox (default) | Website and active tab |
| scenario | Scenario | Yes | Ready by default, Empty, Loading, Failed, Missing, Long list | Sample response, refusal and recovery |
| decision | Decision | Yes | pending, draft, published | Approval question and outcome |
| reveal | number | Yes | Starts at zero, increasing | Return to the requested record and reset filters |
| inspect | boolean | Yes | Off by default | Show the saved video's details |

### Shell controls (new local state)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| agent | Agent | Yes | Codex or Claude Code | Terminal header, session status |
| menu | Menu or null | No | Settings, routines, sample, console, website, agent | Visible menu |
| large | boolean | Yes | Initially off | Terminal text size |
| fullscreen | boolean | Yes | Off unless browser requests fullscreen | Expand or exit |
| routines | boolean | Yes | Off by default | Sample nightly distiller status and illustrative 02:00 time |
| PRODUCTS | Product[] | Yes | One entry per sample product | Marks, order and connected count |
| PERSON | string | Yes | Alex Morgan | Sample site account and initials |
| TARGET | string | Yes | video-2 | Unique result, highlight and connector visibility |
| command | string | Yes | Read only in this mock | Terminal request to prepare a launch video |
| visibility | string | Yes | Public on YouTube | Audience and publishing destination |
| transcript | string[] | Yes | Two reads followed by a draft update | Operation verbs and field descriptions |

### Source record (new)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| project | string | Yes | Workbench | Project name |
| page | string | Yes | Customer segments or Release notes | Source title in console and site |
| title | string | Yes | Nonempty | Record in Mentat or Fuseki |
| summary | string | Yes | Nonempty | Record excerpt |

### VideoCard (existing, benevox/src/clients/web/lib/features/studio/videos/videos-types.ts, line 16)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| id | string | Yes | Stable within the sample | Site link and connector target |
| displayTitle | string | Yes | Nonempty | Title in console, list, board, detail |
| logLine | string | Yes | Same as sample title | Search match |
| version | number | Yes | 3 for sample, 1 for new | Revision under approval |
| channelId | string | Yes | main | Channel identity and filter |
| channelTitle | string | Yes | Kyiaku | Channel label and account for approval |
| state | ProductionState | Yes | Benevox vocabulary | Stage badge and board column |
| updatedAtUtc | string | Yes | ISO instant | Date shown in local time |
| publishedAtUtc | string or null | No | Null until simulated approval | Detail status |
| youTubeVideoId, winningThumbnailUrl, nextState, forwardMoveBlocker | string or null | No | Null, unused by this preview | No remote media, service checks or movement |

### VideosFilters (existing, benevox/src/clients/web/lib/features/studio/videos/videos-types.ts, line 47)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| view | VideosView | Yes | table initially, board | List presentation |
| channelId | string or null | No | All channels or main | Channel filter |
| state | ProductionState or null | No | All states or one stage | Production filter |
| search | string | Yes | Empty or partial title | Visible search query |

### Site preview controls (new local state)

| Field | Type | Required | Limits, default, allowed values | Means |
|---|---|---|---|---|
| theme | dark or light | Yes | Dark initially. The website can switch independently. | Site colors |
| menu | string or null | No | Account, navigation or closed | Website menu |
| detail | VideoCard or null | No | Null for table | Inspected video |
| description | string | Yes | Read-only sample launch description | Draft description |
| page | number | Yes | Zero based, 12 rows per page | Page number and navigation availability |
| rows | VideoCard[] | Yes | 0, 11, 12 or 4,000 plus new entries | Videos, filters, empty results and total pages |
| adding | boolean | Yes | Off initially | New video form visibility |
| title | string | Yes | 1–120 characters after trimming | New sample video title |
| error | string | Yes | Empty until invalid submission | Input refusal |


## Coverage

The 42 rows cover screen inputs and values. The title appears on both sides from the same sample record. A single visible match for its route or entity key gives the line its right endpoint. Geometry comes from the current layout. The application never stores coordinates.

| Screen | Part | Value shown or taken | Held by | Written by |
|---|---|---|---|---|
| Workspace | SiteView | Website and active tab | SiteView.product | Tab or terminal result |
| Workspace | SiteView | Sample response, refusal and recovery | SiteView.scenario | Sample data or reload |
| Workspace | SiteView | Approval question and outcome | SiteView.decision | Keep draft, Publish now or replay |
| Workspace | SiteView | Return to the requested record and reset filters | SiteView.reveal | Navigation |
| Workspace | SiteView | Show the saved video's details | SiteView.inspect | Review video |
| Workspace | Shell controls | Terminal header, session status | Shell controls.agent | Agent picker |
| Workspace | Shell controls | Visible menu | Shell controls.menu | Trigger, outside click, Escape |
| Workspace | Shell controls | Terminal text size | Shell controls.large | Settings or console options |
| Workspace | Shell controls | Expand or exit | Shell controls.fullscreen | Fullscreen control or Escape |
| Workspace | Shell controls | Sample nightly distiller status and illustrative 02:00 time | Shell controls.routines | Routines menu |
| Workspace | Shell controls | Marks, order and connected count | Shell controls.PRODUCTS | Sample registry |
| Workspace | Shell controls | Sample site account and initials | Shell controls.PERSON | Sample identity |
| Workspace | Shell controls | Unique result, highlight and connector visibility | Shell controls.TARGET | Sample response |
| Workspace | Shell controls | Terminal request to prepare a launch video | Shell controls.command | Scripted session |
| Workspace | Shell controls | Audience and publishing destination | Shell controls.visibility | Sample action |
| Workspace | Shell controls | Operation verbs and field descriptions | Shell controls.transcript | Scripted session |
| Workspace | Source record | Project name | Source record.project | Sample result |
| Workspace | Source record | Source title in console and site | Source record.page | Sample result |
| Workspace | Source record | Record in Mentat or Fuseki | Source record.title | Sample result |
| Workspace | Source record | Record excerpt | Source record.summary | Sample result |
| Workspace | VideoCard | Site link and connector target | VideoCard.id | Fixture or local new video |
| Workspace | VideoCard | Title in console, list, board, detail | VideoCard.displayTitle | Fixture or new title |
| Workspace | VideoCard | Search match | VideoCard.logLine | Fixture or new title |
| Workspace | VideoCard | Revision under approval | VideoCard.version | Sample record |
| Workspace | VideoCard | Channel identity and filter | VideoCard.channelId | Sample record |
| Workspace | VideoCard | Channel label and account for approval | VideoCard.channelTitle | Sample record |
| Workspace | VideoCard | Stage badge and board column | VideoCard.state | Sample, form or simulated approval |
| Workspace | VideoCard | Date shown in local time | VideoCard.updatedAtUtc | Sample clock |
| Workspace | VideoCard | Detail status | VideoCard.publishedAtUtc | Local approval |
| Workspace | VideosFilters | List presentation | VideosFilters.view | Table or Board |
| Workspace | VideosFilters | Channel filter | VideosFilters.channelId | Channel picker |
| Workspace | VideosFilters | Production filter | VideosFilters.state | State picker |
| Workspace | VideosFilters | Visible search query | VideosFilters.search | Search box |
| Workspace | Site preview controls | Site colors | Site preview controls.theme | Site theme toggle |
| Workspace | Site preview controls | Website menu | Site preview controls.menu | Sidebar or account control |
| Workspace | Site preview controls | Inspected video | Site preview controls.detail | Title, Review video or Videos |
| Workspace | Site preview controls | Draft description | Site preview controls.description | Sample detail response |
| Workspace | Site preview controls | Page number and navigation availability | Site preview controls.page | Next, Previous or filter reset |
| Workspace | Site preview controls | Videos, filters, empty results and total pages | Site preview controls.rows | Sample response and new video |
| Workspace | Site preview controls | New video form visibility | Site preview controls.adding | New video, Cancel or success |
| Workspace | Site preview controls | New sample video title | Site preview controls.title | Title input |
| Workspace | Site preview controls | Input refusal | Site preview controls.error | New video form |

## Refusals

| Input | Rule | Words the screen shows |
|---|---|---|
| New video | Whitespace or empty | Enter a title for the sample video. |
| Search or filter | No matching row | No videos match. Clear filters |
| Publication | Draft not available in the sample | Reload the draft before publishing. |
| Website | Failed response | The connection was interrupted. Try loading the page again. |
| Saved video | Missing target | This draft is missing. Restore sample |

## Open

Focus is approved as a visual reference. The actual publishing provider, permissions, video readiness and revision checks remain with the product and trusted desktop host.
