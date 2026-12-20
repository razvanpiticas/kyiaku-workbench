# Builds the test package and checks it on a clean Debian computer with a normal member account.
FROM node:24-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends rpm binutils && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.1 --activate
WORKDIR /workbench
COPY . .
# Electron downloads itself at its first use, which would count as a test's own time.
RUN pnpm install --frozen-lockfile && pnpm exec install-electron
# The released channel with a throwaway key. It comes first, because the test build that the other tests use takes its place.
RUN openssl genpkey -algorithm ed25519 -out /tmp/release.pem \
  && WORKBENCH_CHANNEL=production WORKBENCH_RELEASE_KEY_FILE=/tmp/release.pem WORKBENCH_DOWNLOADS_URL=https://release.test pnpm package
RUN pnpm package && pnpm package:updates

FROM node:24-bookworm-slim
# The slim image has no curl or wget, like a fresh desktop without developer tools. openssl makes the test release host's certificate.
RUN apt-get update && apt-get install -y --no-install-recommends xvfb xauth dbus ca-certificates openssl && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash member && useradd --create-home --shell /bin/bash neighbour
# Debian's own Python is too old for last30days.
COPY --from=python:3.13-slim-bookworm /usr/local /opt/python
COPY --from=build --chown=member /workbench /workbench
WORKDIR /workbench
