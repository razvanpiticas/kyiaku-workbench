# Workbench

Work with an agent in a terminal on the left and follow its changes across Mentat, Fuseki and Benevox on the right. Tick the products' routines that this computer runs at their times, also while the window is closed.

## Build and run

Needs Node 24 and pnpm 9.

```powershell
pnpm install
pnpm start
```

`pnpm package` builds the signed test installer and the update for the current system in `artifacts/packages`. See [testing](.docs/wiki/system-wide/testing.md) for the checks.

## Approved workspace design

[Focus](.impeccable/mocks/approved/workbench/index.html) is the approved mock for [KWB-2](https://fuseki.dev/dashboard/items/KWB-2). Open the HTML file locally to try the workspace with sample data. All actions stay offline.

[Design guide](DESIGN.md) · [Mock source and checks](.impeccable/mocks/approved/workbench/source/README.md) · [Product vision](.docs/product/product-vision.md)

![Focus with a console result connected to its matching Benevox video](.impeccable/mocks/approved/workbench/shots/workspace-ready.png)
