# syntax=docker/dockerfile:1
# Builds the test package and checks it on a clean Debian computer with a normal member account.
FROM node:24-bookworm AS packages
RUN apt-get update && apt-get install -y --no-install-recommends rpm binutils && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.1 --activate
WORKDIR /workbench
# Only the manifests and the lockfile decide what is installed, so a change of the source reuses this layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/desktop/package.json apps/desktop/
COPY apps/helper/package.json apps/helper/
COPY packages/agents/package.json packages/agents/
COPY packages/contracts/package.json packages/contracts/
COPY packages/products/package.json packages/products/
COPY packages/programs/package.json packages/programs/
COPY packages/video-engine/package.json packages/video-engine/
COPY packaging/package.json packaging/
# Electron downloads itself at its first use, which would count as a test's own time.
RUN pnpm install --frozen-lockfile && pnpm exec install-electron

FROM packages AS build
COPY . .
# The released channel with throwaway keys. It comes first, because the test build that the other tests use takes its place.
# Every Linux file it makes must carry a good detached signature, and the rpm its own one.
# Released packages sign both tool lists. The Linux tests never download these files.
RUN mkdir -p artifacts/video-tools artifacts/person-tools && node --input-type=module <<'JS'
import { writeFileSync } from "node:fs"
const part = kind => ({
  kind, version: "1.0.0", os: "linux", arch: process.arch, url: "https://release.test/" + kind,
  digest: "0".repeat(64), size: 1, unpacked: 1,
})
const list = (name, data) => writeFileSync("artifacts/" + name + "/" + name + "-linux-" + process.arch + ".json", JSON.stringify(data))
list("video-tools", part("video-tools"))
list("person-tools", { clips: part("person-tools"), photographs: part("person-photographs") })
JS
RUN openssl genpkey -algorithm ed25519 -out /tmp/release.pem \
  && gpg --batch --passphrase '' --quick-gen-key "Workbench Container Releases" ed25519 sign never \
  && touch /tmp/gpg-passphrase \
  && WORKBENCH_CHANNEL=production WORKBENCH_RELEASE_KEY_FILE=/tmp/release.pem WORKBENCH_DOWNLOADS_URL=https://release.test \
    WORKBENCH_GPG_KEY="Workbench Container Releases" WORKBENCH_GPG_PASSPHRASE_FILE=/tmp/gpg-passphrase pnpm package \
  && for signature in artifacts/packages/workbench-linux-*.asc; do gpg --verify "$signature" "${signature%.asc}"; done \
  && test "$(ls artifacts/packages/workbench-linux-*.asc | wc -l)" -eq 4 \
  && gpg --armor --export "Workbench Container Releases" > /tmp/release-key.asc \
  && rpmkeys --import /tmp/release-key.asc \
  && rpmkeys --checksig artifacts/packages/workbench-linux-*.rpm | grep "signatures OK"
RUN pnpm package && pnpm package:updates

FROM node:24-bookworm-slim
# The slim image has no curl or wget, like a fresh desktop without developer tools. openssl makes the test release host's certificate.
RUN apt-get update && apt-get install -y --no-install-recommends xvfb xauth dbus ca-certificates openssl && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash member && useradd --create-home --shell /bin/bash neighbour
# Debian's own Python is too old for last30days.
COPY --from=python:3.13-slim-bookworm /usr/local /opt/python
# The installed packages come in a layer of their own, which a change of the source leaves alone.
COPY --from=packages --chown=member /workbench /workbench
COPY --from=build --chown=member --exclude=**/node_modules /workbench /workbench
WORKDIR /workbench
