# Releases and upstream updates

This fork adds one feature to [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper): remote images are embedded in the note as `data:image/...;base64,...` links. Version numbers match the upstream release that a build contains.

## Following upstream

`.github/workflows/sync-upstream.yml` runs daily. When upstream publishes a release, it merges the tag into `main`, runs the unit tests, clips a page with the built extension in Chromium, then pushes a `v<version>` tag and publishes the build. If the merge conflicts or a check fails, nothing is pushed and the run fails; GitHub emails whoever last edited the schedule. The workflow token may not push changes to workflow files, so a release in which upstream adds one also has to be merged by hand.

To merge by hand, commit and push `main` as below. The next daily run, or a manual one, tests and publishes it:

```bash
git fetch --no-tags https://github.com/obsidianmd/obsidian-clipper.git refs/tags/<version>
git merge -m "Merge upstream <version>" FETCH_HEAD
git push origin main
gh workflow run sync-upstream.yml --repo lich13/obsidian-clipper-inline-images
```

To keep merges clean, `package.json`, `package-lock.json`, `tsconfig.json` and the manifests stay identical to upstream. What this fork needs lives in its own files:

- `src/manifest.inline-images.json`: name, description and update URL, applied by webpack to the Chromium build
- `src/inline-images-background.ts`: background side of the image download
- `scripts/crx/`: CRX packaging, with its own lockfile

## Updating a local unpacked install

```bash
scripts/update-dist.sh
```

This replaces `dist/` with the latest release. A browser that loads `dist/` as an unpacked extension reloads it by itself the next time the extension's background starts.

## Releasing a change made in this fork

Add a revision to `src/manifest.inline-images.json`, for example `"version": "1.8.6.1"` on top of upstream 1.8.6. It stops applying once upstream moves on. Then:

```bash
git commit -am "Release 1.8.6.1"
git tag v1.8.6.1
git push --atomic origin main v1.8.6.1
```

## Packaging locally

```bash
npm ci && npm ci --prefix scripts/crx
npm run build:chrome
node scripts/crx/package-crx.mjs
```

This writes the `.crx`, the `.zip` and `updates.xml` to `builds/crx/`.

The signing key is stored at `build/keys/obsidian-web-clipper-inline-images.pem` and is ignored by git; GitHub Actions reads it from the repository secret `CRX_PRIVATE_KEY_PEM`. Keep this key stable: changing it changes the extension ID and breaks the update chain.

Pushing to `main` also publishes the CRX and `updates.xml` to `https://lich13.github.io/obsidian-clipper-inline-images/`. Chrome and Brave only install such a CRX on Linux or on managed devices, so on macOS and Windows load the unpacked `dist/` folder instead.
