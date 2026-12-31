# PodNotes docs

The docs site (https://podnotes.obsidian.guide), built with
[Astro Starlight](https://starlight.astro.build/). This directory is a
standalone pnpm workspace with its own `pnpm-workspace.yaml` and
`pnpm-lock.yaml`, separate from the plugin's dependencies.

## Layout

- `STYLE.md` is the standard every page follows. Read it before you write.
- `src/obsidian-guide-theme/` is the shared obsidian.guide Starlight theme, a
  copy synced from its source repository with its `sync-theme.mjs` script.
  Never edit it here. Its README says what it provides: the header, search,
  the light and dark themes, **Copy Markdown**, and the LLM files below.
- `astro.config.mjs` describes the site: its name, links, and sidebar, passed to
  the theme's `createObsidianDocsConfig`. It also adds PodNotes' Markdown
  plugins from `src/podnotes-markdown.mjs`.
- `src/pages/index.astro` is the home page, with its styles in
  `src/styles/landing.css` and its working demo in `src/components/Demo.astro`.
  `src/content/docs/index.md` holds the same facts as text, for `/index.md` and
  `llms.txt`. When you change one, change the other.
- `src/components/Head.astro` takes the place of the theme's head on every page. It
  imports two stylesheets, which load after the theme's: `src/styles/palette.css`, the
  site's colors and heading font, and `src/styles/podnotes.css`, for screenshots and
  tables.
- `src/components/Header.astro` adds the home page's **Docs** link to the theme's
  header, and preloads the two fonts every page shows first. The build puts all CSS
  inline and keeps fonts out of it, so a page's first paint waits for nothing but the
  page. Then `src/purge-css.mjs` drops the rules a page cannot use. It keeps every name
  that a script in the build has, so write class names in scripts whole. A `data-*`
  attribute that a script only sets through `dataset.fooBar` needs its name,
  `data-foo-bar`, in the page or a script too.
- `public/_headers` sets how long browsers keep pages and hashed files. Cloudflare
  Pages applies it to every deployment, previews included.
- `src/content/docs/` holds the pages as markdown. Each page sets `slug:`
  frontmatter to its URL path. For example, `slug: commands` serves
  `/commands/`, and `slug: index` serves `/`. The build fails if a page has no
  `slug:`, because Astro would otherwise lowercase the generated slug and
  change URLs such as `/QuickAdd/`. If you change a slug, add a 301 in
  `public/_redirects`. Every page must be in the sidebar.
- `legacy-anchors.json` keeps old section links working. For each page slug, it
  lists old ids under the text of the heading they now point to, or under `""`
  for the top of the page. The build adds each as an empty `<span id>`, so the
  page markdown stays clean. When you rename a heading that people may have
  linked to, add its old id there and to `legacy-fragments.json`.
- After every build, `scripts/legacy-fragments.mjs` fails it if an id in
  `legacy-fragments.json` has no target, and `scripts/check-links.mjs` fails it
  if a page links to a page or `#fragment` that does not exist. The home page's
  old ids are in `src/pages/index.astro`. `scripts/check-styles.mjs` fails it if a page
  lacks the site's own styles, or if Starlight's CSS comes after the home page's.
- `public/` holds static assets served as-is. Older images live in
  `public/resources/` and stay for existing links.

## Screenshots and clips

Every screenshot in `public/screenshots/` and every clip in `public/videos/`
comes from a script that drives this worktree's isolated Obsidian (see
AGENTS.md) with the verify skill's screens tooling and its fixture podcasts.
From the repo root:

```sh
pnpm run build && pnpm run start:e2e-obsidian
node docs/scripts/screenshots.mjs
node docs/scripts/videos.mjs
```

`screenshots.mjs` copies the notes in `screenshots/vault/` into the vault,
creates episode notes and captures timestamps with PodNotes' own commands, as
`screenshots/seed.json` plans them, and writes each shot at 2x as
`<name>.webp` and `<name>-dark.webp`. Where the desktop shot is unreadable on a
phone, it adds a `<name>-phone.webp` crop. It also writes the README demo GIFs.

`videos.mjs` records each clip with real mouse or touch input at 2x, and writes
`<name>.mp4`, a `<name>.webp` poster, and `-dark` twins for pages whose
screenshots have them. Pass clip names to record only those, such as
`node docs/scripts/videos.mjs transcript`.

The shots named `phone-*` are whole phone screens, and the site draws a handset
around them. The scripts set Obsidian's accent color to match the
site, and show the podcast covers in `screenshots/covers/`.

To show a screenshot on a page, write
`![What it shows](/screenshots/<name>.webp)`. The site adds the size, lazy
loading, the dark twin, and the phone crop if there is one. Two screenshots in one
paragraph sit side by side. Astro caches rendered pages, so after you add a
`-dark` or `-phone` file for a shot a page already uses, delete
`node_modules/.astro` before you build. To show a clip,
write `![What it shows](/videos/<name>.mp4)` after a sentence that says what
the clip shows. The site shows its poster and a play button, and
plays it muted on a loop once the reader starts it.

## Brand

The PodNotes mark, `public/brand/podnotes-mark.svg`, is the headphones and bookmark from
the obsidian.guide icon suite, painted in PodNotes' crimson. It is the site's header mark
and favicon, and the source of the Apple touch icon. `readme/hero-light.svg` and
`readme/hero-dark.svg` are the header of the repository's README. `public/brand/og.svg`
is the source of the social preview, `public/screenshots/og.png`. After you change the
mark or the preview, run from the repo root:

```sh
node docs/scripts/brand.mjs
```

## Commands

```sh
pnpm install
pnpm run dev      # local dev server
pnpm run check    # astro check
pnpm run build    # production build into dist/, then the link and style checks
pnpm run preview  # serve the production build
```

From the repo root, `pnpm run docs:build` runs `pnpm install --frozen-lockfile` and the build.

Link to other pages with site-absolute paths such as
`/timestamps/#capture-a-range`, not relative `.md` paths.

## LLM and agent files

The theme writes `/llms.txt`, an index of every page in sidebar order,
`/llms-full.txt`, every page in one file, and `<page-url>.md`, the markdown of
every page, such as `/commands.md`. The home page is `/index.md`.

## Deployment

Cloudflare Pages builds through its GitHub integration with `docs/` as the root
directory. It installs this package's dependencies, runs the dashboard build
command (which ends in `pnpm run docs:build`, an alias of `pnpm run build` here),
and publishes `dist`, set by `pages_build_output_dir` in `wrangler.jsonc`.
The `Docs` check in the Documentation GitHub workflow builds the docs
on every pull request and push to master.
