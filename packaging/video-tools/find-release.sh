#!/bin/bash
# The release workflow asks here whether this version of the video tools is published. A version is made once, and both
# channels of Workbench offer its files, each with its own signature. Its tag stands at the commit that it was made from,
# so other contents under the same number are found here, before they would be left out without a word.
set -euo pipefail

tag="video-tools-$(jq -r .version packaging/video-tools/version.json)"
echo "tag=$tag" >> "$GITHUB_OUTPUT"
found=$(gh api "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$tag" --jq "map(select(.ref == \"refs/tags/$tag\")) | length")
if [ "$found" -eq 0 ]; then
  echo "made=false" >> "$GITHUB_OUTPUT"
  exit 0
fi

changed=$(git diff --name-only "$tag" HEAD -- packaging/video-tools/{sources.ts,sample.mp4,licenses})
if [ -n "$changed" ]; then
  echo "::error::The contents of the video tools changed after $tag was published, and a published version is never made again. Raise the number in packaging/video-tools/version.json."
  echo "$changed"
  exit 1
fi
echo "made=true" >> "$GITHUB_OUTPUT"
