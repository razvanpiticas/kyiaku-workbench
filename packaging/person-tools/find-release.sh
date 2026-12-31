#!/bin/bash
# Once published, the version and the signed manifests must still say what these sources build.
set -euo pipefail

tag="person-tools-$(jq -r .version packaging/person-tools/version.json)"
echo "tag=$tag" >> "$GITHUB_OUTPUT"
found=$(gh api "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$tag" --jq "map(select(.ref == \"refs/tags/$tag\")) | length")
if [ "$found" -eq 0 ]; then
  echo "made=false" >> "$GITHUB_OUTPUT"
  exit 0
fi
if ! git diff --quiet "$tag" HEAD -- packaging/person-tools/{sources.ts,build.ts,licenses}; then
  echo "::error::The contents of the person tools changed after $tag. Raise the number in packaging/person-tools/version.json."
  exit 1
fi
echo "made=true" >> "$GITHUB_OUTPUT"
