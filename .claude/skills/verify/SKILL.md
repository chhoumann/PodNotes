---
name: verify
description: Drive PodNotes in a real Obsidian (headless on Linux, isolated per worktree) the way a user does, and capture screenshot and video evidence. Use to prove or reproduce PodNotes behavior end to end - the player and playback, timestamps and obsidian://podnotes URIs, feeds added in the view, a new install, local files, episode notes, transcripts. Not for the unit suite (pnpm run test) or the tests/e2e suite (pnpm run test:e2e).
---

# Verify PodNotes in real Obsidian

Every command runs from the worktree root. The instance, vault, CLI socket and
profile belong to this worktree only. Never drive the shared `dev` vault or
another worktree's Obsidian. AGENTS.md "Obsidian Runtime Workflow" explains the
machinery. Feature recipes are in [features/README.md](features/README.md).

## Launch

```bash
fnm use && pnpm install --frozen-lockfile  # once per worktree
pnpm run build                             # the vault links the root main.js
pnpm run start:e2e-obsidian                # start, or reuse and reload PodNotes
```

Ready when it prints `Obsidian instance launched for "podnotes-<worktree>"` (or
`reused`). After every later rebuild, reload explicitly. A plain
`obsidian:e2e` attaches to the warm instance without reloading the plugin:

```bash
pnpm run build && pnpm run obsidian:e2e --reload eval code='app.plugins.plugins.podnotes.manifest.version'
```

On Linux the instance runs the Obsidian installed at `/opt/Obsidian`. To verify
on the 1.13.4 floor, install it as AGENTS.md "Obsidian versions" shows, stop the
instance, then prefix every command, `ui.mjs` included, with the older build:

```bash
pnpm run stop:e2e-obsidian
PODNOTES_OBSIDIAN_APP=~/.local/share/obsidian-versions/obsidian-1.13.4/obsidian pnpm run start:e2e-obsidian
PODNOTES_OBSIDIAN_APP=~/.local/share/obsidian-versions/obsidian-1.13.4/obsidian pnpm run obsidian:e2e version
```

`start:e2e-obsidian` and `obsidian:e2e` refuse an instance from a different build.
Stop the instance to return to the default.

A fresh vault (`.obsidian-e2e-vaults/podnotes-<worktree>/`) has PodNotes'
default settings and every core plugin off. Turn on what the user paths below
need, once per vault:

```bash
pnpm run obsidian:e2e plugin:enable id=command-palette filter=core
pnpm run obsidian:e2e plugin:enable id=file-explorer filter=core
```

Start from a clean vault whenever earlier state could matter (a played or
finished episode, a saved feed, an interrupted `test:e2e` run):

```bash
pnpm run stop:e2e-obsidian && rm -rf .obsidian-e2e-vaults && pnpm run start:e2e-obsidian
```

### New install

A fresh vault already has a `data.json`, so it is a later start, not a new
install. To meet PodNotes as a new user does, disable it, delete its
`data.json`, close its view, then enable it. Desktop and mobile both open the
view on a new install only, and keep it closed on every later start. Turn on
mobile emulation first to check the mobile start:

```bash
pnpm run obsidian:e2e dev:mobile on    # optional; reloads Obsidian
pnpm run obsidian:e2e eval code='(async () => { const data = app.vault.configDir + "/plugins/podnotes/data.json"; await app.workspace.detachLeavesOfType("podcast_player_view"); await app.workspace.saveLayout(); await app.plugins.disablePlugin("podnotes"); await app.vault.adapter.remove(data); await app.plugins.enablePlugin("podnotes"); return true; })()'
pnpm run obsidian:e2e eval code='(async () => JSON.stringify({leaves: app.workspace.getLeavesOfType("podcast_player_view").length, firstRun: document.querySelector(".podcast-view .pn-first-run h1")?.textContent, saved: await app.vault.adapter.exists(app.vault.configDir + "/plugins/podnotes/data.json")}))()'
```

Expect one leaf, `firstRun` `Add your first podcast`, and `saved` true. A
later start stays closed. Close the view, save the layout as above, and
`pnpm run obsidian:e2e reload` leaves zero leaves. After mobile emulation,
run `pnpm run obsidian:e2e dev:mobile off` to return to the desktop.

## Doctor

Run this first, and again whenever something looks off:

```bash
pnpm run obsidian:e2e eval code='JSON.stringify({vault: app.vault.getName(), version: app.plugins.plugins.podnotes?.manifest.version, api: Boolean(app.plugins.plugins.podnotes?.api), uri: Boolean((app.workspace.protocolHandlers ?? app.workspace.protocolHandler?.handlers)?.has("podnotes"))})'
pnpm run obsidian:e2e dev:errors
pnpm run obsidian:e2e version
```

Expect `vault` `podnotes-<worktree>`, `api` and `uri` true, no PodNotes
errors, and `version` naming the build you selected. If you rebuilt since the
last `--reload`, the instance runs the old bundle: reload before trusting
anything.

## Drive

Drive through what a user touches: the PodNotes view, Settings, the command
palette, the file menu, links in notes. Reach for internal setters only to
read state.

- **UI.** `node .claude/skills/verify/ui.mjs` sends real mouse and keyboard
  events to the running instance. `click`, `type`, `fill` and `wait` wait up
  to 10 s for exactly one visible match. `key` and `uri` do not wait:

    ```bash
    node .claude/skills/verify/ui.mjs click '.podcast-view button.pn-navitem' --text 'Latest episodes'
    node .claude/skills/verify/ui.mjs click '.podcast-view .pn-ep-main' --text 'Fixture Episode 1'
    node .claude/skills/verify/ui.mjs click '.nav-file-title[data-path="Fixtures/Local Fixture.wav"]' --right
    node .claude/skills/verify/ui.mjs fill '.podcast-view input[aria-label="Search or paste a link"]' "$FEED"
    node .claude/skills/verify/ui.mjs key Escape
    node .claude/skills/verify/ui.mjs wait '.podcast-view button.pn-result[aria-label="Add PodNotes Fixture"]'
    ```

- **Commands.** The user path is the palette. The command name is the
  `--text` filter, without the `PodNotes:` prefix:

    ```bash
    node .claude/skills/verify/ui.mjs key Ctrl+p
    node .claude/skills/verify/ui.mjs type .prompt-input 'Show player'
    node .claude/skills/verify/ui.mjs click .suggestion-item --text 'Show player'
    ```

    The direct path is `pnpm run obsidian:e2e command id=podnotes:podnotes-show-leaf`.
    Command ids are in `src/commands.ts`. Capture commands such as
    `capture-timestamp` run from anywhere. They write into the last focused
    editor, else the episode note.

- **URIs.** Click the link in a note (Reading view), or deliver it the way
  Obsidian does when the OS hands it over:
  `node .claude/skills/verify/ui.mjs uri 'obsidian://podnotes?episodeName=...&url=...&time=12'`.
  Never run `xdg-open obsidian://...` from your shell: it reaches the system
  Obsidian profile, not this instance.

- **Fixtures.** `node .claude/skills/verify/fixtures.mjs feed` serves the
  `PodNotes Fixture` podcast from 127.0.0.1 and prints its feed URL. It has
  `Fixture Episode 1` and `Fixture Episode 2`, 60 s WAV enclosures each.
  `node .claude/skills/verify/fixtures.mjs feed-b` prints a second feed,
  `PodNotes Fixture B`, whose episode titles repeat the first feed's.
  `node .claude/skills/verify/fixtures.mjs audio` writes
  `Fixtures/Local Fixture.wav` (60 s) into the vault.

- **Runtime state.** `app.plugins.plugins.podnotes.api` has `podcast`,
  `isPlaying`, `currentTime`, `length`, `playbackRate` and `volume`:

    ```bash
    pnpm run obsidian:e2e eval code='JSON.stringify({episode: app.plugins.plugins.podnotes.api.podcast?.title, playing: app.plugins.plugins.podnotes.api.isPlaying, time: app.plugins.plugins.podnotes.api.currentTime})'
    ```

- **Stored state.** Read `data.json` on disk. `savedFeeds` is keyed by feed
  title. `playedEpisodes` is keyed by `<podcast>::<title>` and holds `time`,
  `duration` and `finished`. `queue`, `favorites` and `localFiles` hold
  `.episodes`. `timestamp.template` holds the capture format. A change saves
  within a moment. The position of a playing episode is a checkpoint, taken every
  5 s and written at most every 10 s; pausing or hiding the window writes the
  live position at once, and
  `eval code='app.plugins.plugins.podnotes.flushSaves()'` writes the last checkpoint:

    ```bash
    jq '{feeds: (.savedFeeds | keys), current: .currentEpisode.title, played: .playedEpisodes}' .obsidian-e2e-vaults/*/.obsidian/plugins/podnotes/data.json
    pnpm run obsidian:e2e read path='Verify/Timestamps.md'
    ```

`obsidian eval` exits 0 even when the code throws. Read the output: a value
starts with `=> `, a failure with `Error:`.

## Evidence

Write evidence under `.obsidian-e2e-artifacts/<feature>/`. The folder is
git-ignored, and neither `stop` nor a vault reset touches it.

```bash
pnpm run screenshot:e2e-obsidian .obsidian-e2e-artifacts/player/playing.png       # the PodNotes view
pnpm run capture:e2e-obsidian screenshot .obsidian-e2e-artifacts/feeds/settings.png --modal
pnpm run capture:e2e-obsidian screenshot .obsidian-e2e-artifacts/notes/window.png  # whole window
pnpm run record:e2e-obsidian .obsidian-e2e-artifacts/player/flow.mp4 -- .obsidian-e2e-artifacts/player/drive.sh
pnpm run capture:e2e-obsidian sheet .obsidian-e2e-artifacts/player/flow.mp4 .obsidian-e2e-artifacts/player/flow-sheet.png
```

For a before/after comparison with the v3 design, capture the view at the
design's widths (sidebar 320, pane 820, phone 390) in both themes:

```bash
node .claude/skills/verify/screens.mjs set all <label>   # every state, plus a sheet each beside the prototype
```

To see PodNotes offline, `screens.mjs offline on` makes the renderer offline
through CDP `Network.emulateNetworkConditions`, so `navigator.onLine` is false
and the window fires `offline`. Obsidian sends every `requestUrl` call, feeds
included, from its main process. Neither CDP nor Electron's session emulation
reaches that process, so `offline on` also stops the fixture server. It fails
unless the event fired and the first saved feed is unreachable. The server
lets artwork be cached for a day, so covers seen online still show offline.
`offline off` restarts the server and goes back online. A window reload, such
as entering or leaving mobile emulation, puts the renderer back online, so run
`offline on` again after it.

`screenshot` and `record` reveal the PodNotes view first and fail without
capturing when it does not open. `record` then records the window while the driver runs.
The driver is an executable script of `ui.mjs` and `obsidian:e2e` calls with short
`sleep`s between steps. A driver that exits non-zero discards the take.
Without a driver, `record` takes 3 s.

A proof holds when it meets these standards:

- It drives the user path from the feature file, not an internal setter.
- It captures the action and the resulting state, not only the final screen.
- It checks side effects with a second read: `data.json`, the note on disk,
  `api` state.
- It records the Obsidian version, the feed URL or local file, and the exact
  commands.
- You opened every PNG, and a contact sheet or frame of every video, and saw
  the behavior in it. Report anything that looks off in the UI.

## Cleanup

```bash
node .claude/skills/verify/fixtures.mjs stop
pnpm run stop:e2e-obsidian
pnpm run stop:e2e-obsidian --dry-run      # expect "pids: none"
```

`stop` ends only this worktree's process tree (Obsidian and Xvfb) and removes
its profile. It keeps the vault and `.obsidian-e2e-artifacts/`. Delete
`.obsidian-e2e-vaults` too when the next run should start clean.

## Helpers

- `.claude/skills/verify/net.mjs` runs as `watch`, `log` or `unwatch`. It logs
  every `fetch` and `requestUrl` call PodNotes makes, without query strings,
  and answers ElevenLabs, Deepgram, OpenRouter and OpenAI with a fixture
  provider while it watches. It decodes Grok's MP3 uploads with Chromium's
  decoder and hears a tone under 500 Hz as one speaker and a higher tone as
  another, and logs each upload's `decodedSeconds` and `heardSpeakers`. Audio
  it cannot decode is answered with a 400. It answers Voxtral with segments, or
  a 400 when asked for word times, and Qwen3 ASR with words and no speakers.

- `.claude/skills/verify/ui.mjs` sends trusted input through
  `obsidian dev:cdp`. Its verbs are `click <css> [--text <s>] [--right]`,
  `type <css> <text>` (insert at the cursor), `fill <css> <text>` (replace),
  `key <Enter|Escape|Tab|ArrowUp|ArrowDown|Backspace|<char>|Ctrl+<char>>`,
  `wait <css> [--text <s>]`, and `uri <obsidian://...>`. `--text` matches a
  substring; with `--exact`, only an element whose visible text is exactly
  `<s>`. `click`, `type`, `fill` and `wait` wait up to 10 s; `--timeout <ms>`
  changes that. They also
  wait until nothing covers the element's center, and fail with
  `covered by <tag.class>` when it stays covered, as under the full player. `key` and
  `uri` do not wait. Each CLI call fails after 15 s without an answer.
- `.claude/skills/verify/screens.mjs` captures pixels, not behavior. Its verbs
  are `place <sidebar|pane|phone>` (fails unless the view measures 320 x 720,
  820 x 680, or a 390 x 844 phone screen), `theme <light|dark>`,
  `seed <empty|library|episodes|lists|local|offline>` (replaces `data.json`
  while PodNotes is disabled and deletes the episode notes; `local` and
  `offline` also write media files into the vault), `go '<page JSON>'`,
  `offline <on|off>`, `shot <file.png>`, and
  `set <state|player|all> <label> [--widths ...] [--themes ...]`. `set` writes
  `.obsidian-e2e-artifacts/screens/<label>/<state>-<width>-<theme>.png` and a
  `<state>-sheet.png` with the design prototype's screen beside each shot, when
  the design has one. The states are `first-run`, `add-podcast`, `library`,
  `episodes`, `error-feed`, `queue`, `playlists`, `playlist`, `latest`,
  `played`, `local-files`, `offline` and `status-bar`, and the player's
  `now-playing`, `mini-player`, `capture`, `chapters`, `up-next`, `transcript`,
  `up-next-empty`, `no-chapters`, `video`, `local-player` and `media-error`.
  `set player` runs the player's states and `set all` every state; both go on
  past a failed state and fail at the end. `set` opens each page by its page
  JSON, so a state works on any version of the view. A player state plays an
  episode until its media loads and pauses it at a fixed second.
  `capture`, `chapters`, `up-next`, `up-next-empty` and `transcript` then press the full
  player's `Timestamp`, `Chapters`, `Up next` or `Transcript` button, and fail at once
  without a button that reads exactly that, as on a full player before v3.
  `shot` hides Obsidian's status bar, except in `status-bar`, which puts a
  `9 properties` item in it over the mini player and has no phone shot, because
  Obsidian hides the status bar on mobile. The states and their seeded data
  live in `screens/scenes.mjs`, the instance calls in `screens/instance.mjs`,
  and the contact sheet in `screens/sheet.mjs`.
- `.claude/skills/verify/fixtures.mjs` runs as `feed`, `feed-b`, `transcripts`,
  `private`, `library`, `retitle`, `requests`, `server`, `transcriptions`,
  `audio [vault path]` or `stop`. `server` prints the address of an
  OpenAI-compatible transcription server on the same port, for the
  "OpenAI-compatible server" provider's Server address. It answers
  `POST /v1/audio/transcriptions` with verbose_json words, two sentences 12 s
  apart, whatever the audio, and json's text when asked for json. The model
  `json-only` refuses verbose_json with a 400, as OpenAI's gpt-transcribe does.
  `transcriptions` prints each request it answered: its Authorization header,
  model, response format, timestamp granularities, file type and size.
  `private` prints a feed at `priv3.supercast.com`, an address PodNotes keeps in
  SecretStorage as it does a Supercast subscriber's. `library`
  prints the URL of a manifest of eight podcasts, one whose feed answers 404, and
  one more feed to add. Their episodes' media is silence as long as the feed
  says. `#213` has chapters and a WebVTT transcript, and `Signal & Noise` has a 10 s video episode that
  ffmpeg makes on its first request and one whose media answers 404. `retitle` renames the first feed's two episodes to
  `Renamed Opening Show` and `Renamed Closing Show`, keeping their GUIDs, until
  the server stops. `requests` prints the paths
  PodNotes fetched from the server. The feed URL uses the host `podnotes.test`,
  because PodNotes refuses literal loopback hosts. The instance maps it to
  127.0.0.1 with Chromium's `--host-resolver-rules`, so it needs no DNS, and an
  Obsidian started any other way cannot reach it. Its port is fixed per
  worktree, so a saved feed survives a server restart.
