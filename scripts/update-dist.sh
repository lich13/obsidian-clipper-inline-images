#!/usr/bin/env bash
# Replaces dist/ with the latest released build. A browser that loads dist/ as an
# unpacked extension picks it up the next time the extension's background starts.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
repo=lich13/obsidian-clipper-inline-images

latest="$(gh release view --repo "$repo" --json tagName --jq '.tagName | ltrimstr("v")')"
current="$(jq -r .version "$root/dist/manifest.json" 2>/dev/null || true)"
if [[ "$(printf '%s\n' "$current" "$latest" | sort -V | tail -n 1)" == "$current" ]]; then
	printf 'Already up to date: %s (latest release: %s)\n' "$current" "$latest"
	exit 0
fi

# Unpack next to dist/ so that the final swap is a rename on the same volume.
work="$(mktemp -d "$root/.dist-update.XXXXXX")"
trap '/usr/bin/trash "$work"' EXIT
gh release download "v$latest" --repo "$repo" --pattern '*-latest.zip' --dir "$work"
unzip -q "$work"/*-latest.zip -d "$work/dist"
if [[ "$(jq -r .version "$work/dist/manifest.json")" != "$latest" ]]; then
	printf 'The release archive does not contain version %s\n' "$latest" >&2
	exit 1
fi

[[ ! -d "$root/dist" ]] || mv "$root/dist" "$work/previous"
if ! mv "$work/dist" "$root/dist"; then
	[[ ! -d "$work/previous" ]] || mv "$work/previous" "$root/dist"
	exit 1
fi
printf 'Updated %s -> %s\n' "${current:-none}" "$latest"
