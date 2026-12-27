# Contributing to PodNotes

Thanks for helping. This guide covers how to build PodNotes, run its checks, test it in Obsidian, and open a pull request. [AGENTS.md](AGENTS.md) has the full details on every tool mentioned here.

## Set up

PodNotes uses pnpm 12 and targets the Node version in `.nvmrc` (Node 22), while also supporting Node 24 LTS and newer. Switch to `.nvmrc` first, for example with `nvm install` or `fnm use --install-if-missing`, which also install it if needed. `corepack enable pnpm` then gives you the pnpm version that `package.json` pins. `pnpm install --frozen-lockfile` installs the exact versions in `pnpm-lock.yaml`.

```
corepack enable pnpm
pnpm install --frozen-lockfile
pnpm run build
```

`pnpm run build` type-checks PodNotes and writes the production `main.js` to the repository root. While you work, `pnpm run dev` rebuilds on every change. It keeps running until you stop it with `Ctrl+C`.

## Try your build

PodNotes tests against the Obsidian desktop app: `Obsidian.app` on macOS, and the `.deb` or tarball install at `/opt/Obsidian` on Linux. A Linux machine without a display also needs `xvfb` and `xauth`. The Flatpak and Snap builds do not work.

The test tools drive Obsidian through its command line client, so set that up once. In Obsidian, open **Settings → General** and turn on **Command line interface** under **Advanced**. In the dialog that opens, select **Register**. If the setting is already on, turn it off and on again to open the dialog. On Linux, this puts the client in `~/.local/bin`, which must come before `/usr/bin` on your `PATH`.

```
pnpm run start:e2e-obsidian
```

This starts an isolated Obsidian with its own vault that loads this checkout's build. After a rebuild, run it again to reload PodNotes. `pnpm run stop:e2e-obsidian` stops it.

To use your own test vault instead, link `main.js`, `manifest.json`, and `styles.css` from the repository root into the vault's `.obsidian/plugins/podnotes/` folder. After each rebuild, turn PodNotes off and on in **Settings → Community plugins**. Use a vault you do not mind breaking.

## Run the checks

CI runs all of these on every pull request. Before you push, run the ones your change affects:

```
pnpm run lint
pnpm run knip
pnpm run format:check
pnpm run typecheck
pnpm run build
pnpm run size
pnpm run test --run
pnpm run test:tooling
pnpm run docs:build
```

`pnpm run format` fixes formatting. `pnpm run size` reports the bundle size. `pnpm run test` runs the Svelte checks and the unit tests, and `--run` stops it from watching for changes. `pnpm run test:tooling` tests the build and checker scripts. `pnpm run docs:build` builds the documentation site and checks its links.

Tests sit next to the code as `*.test.ts`. A test file that needs a DOM starts with `// @vitest-environment jsdom`.

## Test in Obsidian

Behavior such as playback, timestamp links, downloads, local files, and settings migrations depends on Obsidian itself. Check it in a real Obsidian before you open a pull request.

The end-to-end suite in `tests/e2e` runs against the isolated Obsidian on Linux and macOS. `pnpm run test:e2e` stops it, starts it on a fresh vault, and stops it afterwards:

```
pnpm run test:e2e
```

The runner does not support Windows, so check your change by hand there. [AGENTS.md](AGENTS.md#isolated-worktree-instance-macos-and-linux) shows how to send commands to the isolated Obsidian and how to stop leftover instances.

## Change the docs

The documentation site lives in `docs/` and is built with Astro Starlight. [docs/README.md](docs/README.md) explains its layout, and every page follows [docs/STYLE.md](docs/STYLE.md). The site describes the latest release, so put the docs for new behavior in their own pull request. It merges after the release that ships the behavior.

Screenshots come from `node docs/scripts/screenshots.mjs`, which captures them from a seeded vault. Run it after `pnpm run build`, with network access, whenever the UI changes. Never add images by hand.

## Open a pull request

- Title the pull request in the Conventional Commits style, such as `fix: keep the queue order after a restart`. The type is one of `feat`, `fix`, `perf`, `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore`, or `revert`. The title becomes the commit on `master`, and the release notes are generated from it.
- Mark a breaking change with a `BREAKING CHANGE:` footer in your commit message, which GitHub copies into the squash commit body, and say so under **Release impact**. The title check rejects the `!` breaking marker, as in `feat!:`.
- Fill in the template: what changed for users, how you verified it (commands, Obsidian version, and platform), and any settings, storage, API, or URI impact. Link the issue it fixes, as in `Fixes #123`.
- Add a screenshot or a short recording for a visible change.
- Keep the pull request to one change.

Releases are automated from `master`. Contributors do not tag or publish releases.
