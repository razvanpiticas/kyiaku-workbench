# Workbench

Work with an agent in a terminal on the left and follow its changes across Mentat, Fuseki and Benevox on the right. Tick the products' routines that this computer runs at their times, also while the window is closed. Edit videos in Benevox with the recordings on this computer, which never leave it.

## Build and run

Needs Node 24 and pnpm 9.

```powershell
pnpm install
pnpm start
```

`pnpm video-tools` puts together what Workbench downloads to edit videos (a download of about 400 MB, in `artifacts/video-tools`). `pnpm dev` then offers it, and so does a test package made after it. What it consists of stands in [`sources.ts`](packaging/video-tools/sources.ts), and under which terms in the [third-party notices](THIRD_PARTY_NOTICES.md#the-video-tools). `pnpm test:video` tries the video engine with it.

`pnpm package` builds the signed test installer and the update for the current system in `artifacts/packages`. See [testing](.docs/wiki/system-wide/testing.md) for the checks.

## Releasing

A push to `dev` publishes a Workbench Dev pre-release. A push to `main` publishes production. Nothing else is needed: [`release.yml`](.github/workflows/release.yml) tests, packages, signs and publishes on GitHub, and kyiaku.com, Mentat, Benevox and Fuseki read the new release from there. Every push of either branch makes a release, a change to documents too.

- **Version:** major and minor come from `apps/desktop/package.json`; raise them there. The patch is the last production patch plus 1. A dev release is `<next version>-dev.<run number>`, such as `0.1.3-dev.24`.
- **Notes:** one line per commit subject since the last production tag, so write subjects for members.
- **Video tools:** they have a release of their own, `video-tools-<version>`, made with the first Workbench that offers them. After a change of `packaging/video-tools/sources.ts` the licence texts or the sample, raise the number in `version.json` beside it: a version is made once, and the run fails when its contents changed under the same number.
- **Tests:** only what changed since the last production tag (`pnpm test:affected <tag>`). The live specs show their result but never stop a release.

### Dev release

```powershell
pnpm test:affected                          # the change's own tests, on this machine, before anything is pushed
git fetch origin
git rebase origin/dev                       # dev only moves forward: no merge commits
git push origin HEAD:dev                    # starts the Release run on dev
gh run list --branch dev --workflow release.yml --limit 1   # the run's id
gh run watch <id> --exit-status             # about 30 minutes; non-zero when it fails
```

The run publishes `v<version>-dev.<run>` as a pre-release. Installed Workbench Dev offers it at its next update check. Production installs never see it.

### Production release

Production is always a commit that already passed on `dev`.

```powershell
git fetch origin
git push origin origin/dev:main             # fast-forward main to dev; refused if main has commits dev lacks
gh run list --branch main --workflow release.yml --limit 1
gh run watch <id> --exit-status             # skips the tests when dev passed for this commit, then packages and publishes
gh release view --repo razvanpiticas/kyiaku-workbench       # the new vM.m.p, marked Latest
```

Installed Workbench offers the update at its next check. The download buttons on the four sites show the new version at once.

### When a run fails

A failed run publishes nothing: the draft release is deleted. Read the log once (`gh run view <id> --log-failed`), reproduce every failing spec on this machine, fix them all, then push once. See [CLAUDE.md](CLAUDE.md#ci-is-never-the-debug-loop).

Secrets live in the repository's GitHub secrets: `WORKBENCH_PRODUCTION_RELEASE_KEY`, `WORKBENCH_DEV_RELEASE_KEY`, `WORKBENCH_GPG_PRIVATE_KEY`, `WORKBENCH_GPG_PASSPHRASE` and the live test logins. Jobs, lanes and secrets in full: [The Release Workflow](.docs/wiki/system-wide/testing.md#the-release-workflow). Channels and update addresses: [Channels and releases](.docs/wiki/system-wide/architecture.md#channels-and-releases).

## Approved workspace design

[Focus](.impeccable/mocks/approved/workbench/index.html) is the approved mock for [KWB-2](https://fuseki.dev/dashboard/items/KWB-2). Open the HTML file locally to try the workspace with sample data. All actions stay offline.

[Design guide](DESIGN.md) · [Mock source and checks](.impeccable/mocks/approved/workbench/source/README.md) · [Product vision](.docs/product/product-vision.md)

![Focus with a console result connected to its matching Benevox video](.impeccable/mocks/approved/workbench/shots/workspace-ready.png)
