# PERF0 byte and write-count baseline

This is a historical record. The bundle budgets it describes were removed on
2026-12-25, and `pnpm run size` now only reports the bytes.

Measured first on `origin/master` at `0d82581`, then refreshed after merging
`origin/master` at `7476423`. The current numbers below use the latter
production artifact. Node 22.23.2, npm 10.9.8, Linux. The build uses
production Vite/Rolldown minification and includes injected Svelte CSS.

`npm run build && npm run size` passes.

```text
main.js raw: 307131 bytes; budget 330000 bytes; 22869 bytes remaining
main.js gzip (level 9): 97161 bytes; budget 100000 bytes; 2839 bytes remaining
```

The last gzip budget was 115,364 bytes, and the last raw budget 350,876. On 2026-10-14 it rose from 100,000 for
the full player's Transcript panel, which the owner approved at about 1.9 KB
and which measured 2,576 bytes. The coordinator set 103,000 to keep the
panel's Find and Follow chip and to leave room for fixes in flight. The
numbers above and the rejection proof below were measured against the old
budget. With the panel:

```text
main.js raw: 320728 bytes; budget 330000 bytes; 9272 bytes remaining
main.js gzip (level 9): 101619 bytes; budget 103000 bytes; 1381 bytes remaining
```

On 2026-10-24 it rose from 103,000 for captures that run a QuickAdd choice,
picked in QuickAdd's own picker from settings. Fixes and the ID3 chapters
had taken master to 102,325 bytes, and the QuickAdd captures measured 1,072
more. The coordinator set 104,000. With both:

```text
main.js raw: 318989 bytes; budget 330000 bytes; 11011 bytes remaining
main.js gzip (level 9): 103397 bytes; budget 104000 bytes; 603 bytes remaining
```

On 2026-11-14 it rose from 104,000 for issue #532: OpenAI diarization cuts
MP3s into the fewest balanced chunks under 20 MB and 600 s, skipping ID3v2
tags. With it:

```text
main.js raw: 320267 bytes; budget 330000 bytes; 9733 bytes remaining
main.js gzip (level 9): 104145 bytes; budget 104145 bytes; 0 bytes remaining
```

On 2026-11-14 it rose from 104,145 to 104,290 for the transcription engine,
which measured 104,060 on its own. On top of it, 170 bytes measure audio in other
formats against each model's length cap, for at most 5 s and only while the job
runs, so a long `.m4a` under the size cap is split instead of sent whole, and 60
keep a signed enclosure URL from going to a provider. With them:

```text
main.js raw: 319405 bytes; budget 330000 bytes; 10595 bytes remaining
main.js gzip (level 9): 104290 bytes; budget 104290 bytes; 0 bytes remaining
```

On 2026-11-16 it rose from 104,290 by 930 bytes for the transcription provider
and model settings, their migration, and the ElevenLabs Scribe v3 provider. With
them:

```text
main.js raw: 322274 bytes; budget 330000 bytes; 7726 bytes remaining
main.js gzip (level 9): 105220 bytes; budget 105220 bytes; 0 bytes remaining
```

On 2026-11-16 it rose from 105,220 by 1,342 bytes for OpenRouter: the provider,
its model catalog filter, the speaker label warnings, and uploading an episode
the feed says is longer than the model takes by address. With them:

```text
main.js raw: 326389 bytes; budget 330000 bytes; 3611 bytes remaining
main.js gzip (level 9): 106562 bytes; budget 106562 bytes; 0 bytes remaining
```

On 2026-11-16 it rose from 106,562 by 837 bytes for the speaker reel, which
matches speaker labels across an episode's parts. With it:

```text
main.js raw: 328677 bytes; budget 330000 bytes; 1323 bytes remaining
main.js gzip (level 9): 107399 bytes; budget 107399 bytes; 0 bytes remaining
```

On 2026-11-16 the gzip budget rose from 107,399 by 781 bytes, and the raw budget
from 330,000 by 546, for Voxtral Mini Transcribe 3 and Qwen3 ASR on OpenRouter,
with Qwen3 ASR's punctuation restored from its text letter by letter, so split
words and stretches of text the words leave out keep it. With them:

```text
main.js raw: 330546 bytes; budget 330546 bytes; 0 bytes remaining
main.js gzip (level 9): 108180 bytes; budget 108180 bytes; 0 bytes remaining
```

On 2026-11-16 both rose for the OpenAI-compatible server provider: from 330,546
raw by 3,545 bytes, and from 108,180 gzip by 1,054 bytes. That is the provider, a
verbose_json reader shared with OpenRouter, and Whisper's word pieces joined.
With it:

```text
main.js raw: 334091 bytes; budget 334091 bytes; 0 bytes remaining
main.js gzip (level 9): 109234 bytes; budget 109234 bytes; 0 bytes remaining
```

On 2026-11-20 both rose for the warning after a transcript in parts, which now
says that speakers not matched across parts got new numbers: from 334,091 raw by
14 bytes, and from 109,234 gzip by 6 bytes. With it:

```text
main.js raw: 334105 bytes; budget 334105 bytes; 0 bytes remaining
main.js gzip (level 9): 109240 bytes; budget 109240 bytes; 0 bytes remaining
```

On 2026-11-21 both rose for "Transcribe current episode from audio" offline with
the user's own server, as the Transcript panel's button already ran: from 334,105
raw by 60 bytes, and from 109,240 gzip by 30 bytes. With it:

```text
main.js raw: 334165 bytes; budget 334165 bytes; 0 bytes remaining
main.js gzip (level 9): 109270 bytes; budget 109270 bytes; 0 bytes remaining
```

On 2026-11-21 both rose for Arabic marks restored onto unpunctuated words: from
334,165 raw by 6 bytes, and from 109,270 gzip by 12 bytes. With it:

```text
main.js raw: 334171 bytes; budget 334171 bytes; 0 bytes remaining
main.js gzip (level 9): 109282 bytes; budget 109282 bytes; 0 bytes remaining
```

On 2026-11-21 both fell when the inline styles of Settings rows and the download
Notice moved to the new `styles.css`, which is 998 bytes raw and 517 gzip and has
no budget: from 334,171 raw by 272 bytes, and from 109,282 gzip by 191 bytes.
With it:

```text
main.js raw: 333899 bytes; budget 333899 bytes; 0 bytes remaining
main.js gzip (level 9): 109091 bytes; budget 109091 bytes; 0 bytes remaining
```

On 2026-11-30 both rose for issue #561: the Transcript panel shows the
episode's saved transcript note when its feed has none or the feed's does
not load. It parses the note's timestamp links, clocks, speaker labels and
escapes, and reads the note again when it changes: from 333,899 raw by 2,782
bytes, and from 109,091 gzip by 1,104 bytes. With it:

```text
main.js raw: 336681 bytes; budget 336681 bytes; 0 bytes remaining
main.js gzip (level 9): 110195 bytes; budget 110195 bytes; 0 bytes remaining
```

On 2026-12-05 both rose for issue #568: configurable transcript paragraph
length presets (`default`, `short`, `sentences`, `per-segment`) under
Settings -> Transcripts, persistence validation, and zero-merge cue
grouping: from 336,681 raw by 795 bytes, and from 110,195 gzip by 314 bytes.
With it:

```text
main.js raw: 337476 bytes; budget 337476 bytes; 0 bytes remaining
main.js gzip (level 9): 110509 bytes; budget 110509 bytes; 0 bytes remaining
```

On 2026-12-07 both rose for Vite 8.4.0, whose Rolldown 1.3.4 lowers class
fields with the Oxc runtime 0.160.0. Its `toPrimitive` helper now checks
`typeof Symbol` before it reads `Symbol.toPrimitive`: from 337,476 raw by
21 bytes, and from 110,509 gzip by 7 bytes. No other statement of `main.js`
changed length. With it:

```text
main.js raw: 337497 bytes; budget 337497 bytes; 0 bytes remaining
main.js gzip (level 9): 110516 bytes; budget 110516 bytes; 0 bytes remaining
```

The same day both rose for issue #574: MAI-Transcribe 2.5 in place of
MAI-Transcribe 2 on OpenRouter, whose ID and label are each two characters
longer: from 337,497 raw by 4 bytes, and from 110,516 gzip by 3 bytes.
With it:

```text
main.js raw: 337501 bytes; budget 337501 bytes; 0 bytes remaining
main.js gzip (level 9): 110519 bytes; budget 110519 bytes; 0 bytes remaining
```

On 2026-12-15 both rose for Svelte 5.60.0, by 6,704 raw and 2,502 gzip
bytes. The other six updates from #577 together built the same bytes as
`801b88a`. Svelte's new batch scheduler tracks the versions of derived
dependencies and which branches are visible in each batch, even in synchronous
components. Forcing the unused feature flags off produced an identical bundle.

As a diagnostic, building the new runtime with the 5.57.3 compiler added
6,397 raw and 2,339 gzip bytes. Adding just the new compiler's
`svelte/internal/init-operations` import to that build accounted for the
remaining 307 raw and 163 gzip bytes and reproduced the 5.60.0 bundle
byte for byte. The import initializes DOM traversal when the plugin loads.

```text
main.js raw: 344205 bytes; budget 344205 bytes; 0 bytes remaining
main.js gzip (level 9): 113021 bytes; budget 113021 bytes; 0 bytes remaining
```

On 2026-12-17 the gzip budget rose for #597: template engines return their
warnings instead of showing them, the commands that create files show them,
and episode rows look their notes up from an index. Against `master` at
`cd9f5910`, which measured 343,414 raw and 112,827 gzip bytes, it adds 649 raw
and 259 gzip bytes. The raw budget still fits; the gzip budget rose from
113,021 by 65 bytes. With it:

```text
main.js raw: 344063 bytes; budget 344205 bytes; 142 bytes remaining
main.js gzip (level 9): 113086 bytes; budget 113086 bytes; 0 bytes remaining
```

The same day both rose for #598: the player's state is a union in which every
status but "empty" carries its episode, so the full player takes the episode as
a prop and the player sets a status only when it changes. Against `master` at
`49ed9ac6`, which measured 344,063 raw and 113,086 gzip bytes, it adds 317 raw
and 99 gzip bytes: from 344,205 raw by 175 bytes, and from 113,086 gzip by 99
bytes. With it:

```text
main.js raw: 344380 bytes; budget 344380 bytes; 0 bytes remaining
main.js gzip (level 9): 113185 bytes; budget 113185 bytes; 0 bytes remaining
```

The same day both rose for #599, the LibraryStore refactor: one library that
main.ts creates and passes to each module, in place of module-level stores and
the global plugin store. Slices reached through the library keep their
property names when minified, where module bindings shrank to a letter, and
private feed addresses now travel as an argument. Against `master` at
`30f6a2b0`, which measured 344,380 raw and 113,185 gzip bytes, it adds 2,606
raw and 630 gzip bytes, by which both budgets rose. With it:

```text
main.js raw: 346986 bytes; budget 346986 bytes; 0 bytes remaining
main.js gzip (level 9): 113815 bytes; budget 113815 bytes; 0 bytes remaining
```

The same day both rose for the Obsidian Community directory review fixes:
owning and unloading the timestamp preview `Component`, replacing the deprecated
`window.event` check in `showMenu` with a capture-phase `keydown` listener,
using `createEl("audio")` in transcription splitting, normalizing abort reasons to `Error`, avoiding implicit thenable returns in void
callbacks, and guarding parsed chapters JSON. Against `master` at `dca19d35`
(346,986 raw and 113,815 gzip bytes), it adds 506 raw and 152 gzip bytes. With
it:

```text
main.js raw: 347492 bytes; budget 347492 bytes; 0 bytes remaining
main.js gzip (level 9): 113967 bytes; budget 113967 bytes; 0 bytes remaining
```

On 2026-12-22 both rose for #615, the episode description: a modal opened from the
episode menu and the player's artwork, the cleanup that makes a feed's HTML safe to
show in it and in notes, and the artwork's button. Against `master` at `e4009ea0`, which measured
347,492 raw and 113,964 gzip bytes, it adds 3,384 raw and 1,400 gzip bytes. With it:

```text
main.js raw: 350876 bytes; budget 350876 bytes; 0 bytes remaining
main.js gzip (level 9): 115364 bytes; budget 115364 bytes; 0 bytes remaining
```

Gzip uses Node's `gzipSync` at level 9, without a filename or timestamp.
Budgets use decimal bytes. The brief's 96,533-byte reference is unexplained.
This report fixes the compressor instead of comparing compressed sizes across
tools.

Five independent reads and gzip operations produced the same values, with
zero errors. Decompressing every result reproduced the original bundle.
The raw and gzip ranges were both zero bytes. These are byte measurements,
not startup or shared-runner timing claims.

For the rejection proof, copy production `main.js` and append a comment with
100,000 random bytes encoded as base64. Run the same CLI on that copy.
The copy is valid JavaScript, and root `main.js` remains untouched.

```text
$ npm run size -- .audit/inflated-main.js
.audit/inflated-main.js raw: 440473 bytes; budget 330000 bytes; OVER by 110473 bytes
.audit/inflated-main.js gzip (level 9): 198189 bytes; budget 100000 bytes; OVER by 98189 bytes
Exit status: 1
```

Separate CLI tests reject a gzip breach below the raw budget, accept the raw
boundary, reject one additional raw byte, and reject missing or empty builds.

## Large v2 document

Run `npm run size:data`. The frozen NPR stress fixture and workload are described in
[`tests/fixtures/persistence/README.md`](../tests/fixtures/persistence/README.md).
It contains 50 feeds, 2,000 history entries, 200 distinct saved episodes,
and 721 complete episode copies across downloads, Local files, playlists,
favorites, queue, and current episode. The production parser and v2 codec
validate it without warnings or dropped content.

The document is 5,593,476 compact UTF-8 bytes and 5,813,212 bytes in Obsidian's
two-space JSON format. Five generations produced identical sizes, with zero
errors and zero-byte ranges. The 1,500,000-byte goal is advisory. This workload
exceeds it by 4,313,212 bytes. No persistence budget or schema change is added.

| Collection                 | Compact bytes | data.json bytes |
| -------------------------- | ------------: | --------------: |
| savedFeeds                 |         42655 |           45611 |
| podNotes                   |         24712 |           28218 |
| playedEpisodes             |        450118 |          552124 |
| favorites                  |        732138 |          745579 |
| queue                      |        138946 |          141667 |
| playlists                  |       1389129 |         1421767 |
| downloadedEpisodes         |       1405250 |         1436606 |
| localFiles                 |       1403950 |         1434791 |
| currentEpisode             |          5377 |            5455 |
| Other settings and framing |          1201 |            1394 |

Identical repeated snapshots occupy 2,279,712 compact bytes. Description and
content JSON strings occupy 4,252,002 bytes across all copies. These diagnostics
overlap and do not promise removable savings. NPR publishes identical
description and content here; both fields remain intact.

Adding the real RSS guid as a hypothetical `podnotesGuid` field to every copy
adds 38,934 compact bytes and 46,540 two-space JSON bytes. Of that overhead,
17,334 compact bytes occur on identical repeated snapshots. The baseline has
no `podnotesGuid` field. An additive candidate comparison refuses existing
value changes, array changes, and collection membership changes.

The CLI prints every top-level collection and setting. Field rows plus a
separate framing row must equal the serialized document exactly. CI appends
both reports to the Test run's step summary.

## Real Obsidian write counts

Obsidian 1.13.7, Linux under Xvfb, isolated vault `podnotes-ci-size-budgets`.
The vault initially had no feeds or history. It links this worktree's root
production bundle. No shared dev vault was used.

```bash
npm run start:e2e-obsidian
npm run count:writes -- start
# Observe an idle window, or perform an awaited scenario.
npm run count:writes -- report
npm run count:writes -- stop
npm run obsidian:e2e -- dev:errors
npm run stop:e2e-obsidian
```

One 60-second idle observation recorded zero attempted writes. For the large
fixture, temporary runtime settings were passed through `saveSettingsStrict`.
The recorder observed one attempt, one completion, zero failures, and zero
in-flight writes. Its 5,813,212-byte count equaled the actual file size.
The persisted file retained 50 feeds, 2,000 history entries, and 200 downloads.
An unrelated vault-file write recorded zero PodNotes writes.

The recorder was removed, the original settings and on-disk document were
restored, and the fixture files were removed. Obsidian reported no captured
runtime errors. The isolated instance stopped successfully.

These counts cover this renderer's adapter writes to the exact PodNotes
`data.json` path. They exclude startup before installation, external sync
writers, and separate feed caches. Reloading the plugin invalidates a run.
One earlier observation was discarded because the plugin instance changed.

After the master merge, disabling PodNotes during a recording still permitted
`report` and `stop`. Both returned incomplete counts with exit status 1.
`stop` removed the recorder and restored the original adapter method.
The isolated instance then stopped successfully.

Obsidian's `writeJson` catches adapter failures. The recorder therefore wraps
the adapter's exact-path write and observes its rejection directly, rather
than treating a fulfilled `saveData` call as disk success. Propagating those
failures into PodNotes persistence is a follow-up for PERS1.
