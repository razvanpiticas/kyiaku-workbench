# Builds the test package and checks it on a clean Debian computer with a normal member account.
FROM node:24-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends rpm binutils && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.1 --activate
WORKDIR /workbench
COPY . .
# Electron otherwise arrives during the first test.
RUN pnpm install --frozen-lockfile && pnpm exec install-electron && pnpm package

FROM node:24-bookworm-slim
# The slim image has no curl or wget, like a fresh desktop without developer tools.
RUN apt-get update && apt-get install -y --no-install-recommends xvfb xauth dbus ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/bash member && useradd --create-home --shell /bin/bash neighbour
COPY --from=build --chown=member /workbench /workbench
WORKDIR /workbench
