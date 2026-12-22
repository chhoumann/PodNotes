---
title: Upgrade PodNotes
slug: upgrade
description: What to do when you update PodNotes from an older version, with checklists for your devices, notes, settings, and transcripts.
next: false
---

Most updates need nothing from you. If you skipped a few versions, find yours and read only what it names.

| You have | Read |
| --- | --- |
| 2.21.1 or earlier | The whole page, starting with [Update every device first](/upgrade/#update-every-device-first) |
| 2.22.0 to 2.24.0 | [Transcription in 2.25.0](/upgrade/#transcription-in-2250) and [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models) |
| 2.25.0 to 2.29.3 | [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models), if you transcribe with OpenRouter |

Your version is next to PodNotes in **Settings → Community plugins**.

## Update every device first

:::danger[One forgotten device can wipe the others]
PodNotes 2.21.1 and earlier overwrite the library that your devices share. Do not open PodNotes on a device until it has the new version.
:::

On each device that shares your vault:

- [ ] Copy `.obsidian/plugins/podnotes/data.json` to a folder outside your vault. [Fix save problems](/save-problems/) says how to find it.
- [ ] In **Settings → Community plugins**, select **Check for updates**, then **Update** next to PodNotes.
- [ ] Check that the version there is 2.22.0 or later.
- [ ] Let your vault finish syncing.

Obsidian Sync can update plugins for you, so a device may already have the new version when you get to it.

## The redesign in 2.22.0

The view, the player, and the settings all changed. Your library, notes, and links stay.

### Find your way around

![The PodNotes Library with four numbered spots: the plus button, the queue row, the podcast covers, and the player at the bottom](/screenshots/new-view.webp)

1. **Add podcast**, the plus, replaces the search in settings.
2. The [queue and playlists](/playlists/) have their own pages.
3. Select a cover to open the show. **Podcast options** there removes it or creates its note.
4. Select the mini player to open the [full player](/player/), with chapters, transcript, and queue.

The view opens by itself only once, on a new install. After that, run **PodNotes: Show player**.

### Check these once

- [ ] **Private feeds:** on each other device, open every show that says **Address not on this device** and [enter its address](/private-feeds/#use-a-private-feed-on-another-device). Copy it from your podcast provider, because PodNotes does not show it.
- [ ] **Old notes:** before you rename or move a note made before 2.22.0, read [How PodNotes finds a note](/notes/#how-podnotes-finds-a-note).
- [ ] **Your note template:** if you wrote your own, [update its resume link](/notes/#update-the-resume-link-in-an-existing-template), so no note gets an empty one.
- [ ] **Timestamps:** if captures come out as plain text, [make them clickable](/timestamps/#make-timestamps-clickable).
- [ ] **Backups:** old settings files and copies of `data.json` keep any private addresses and keys they held. Store them safely or delete them.

## Transcription in 2.25.0

:::caution[OpenAI turns off its old models in February 2027]
PodNotes 2.24.0 and earlier transcribe with `whisper-1` and `gpt-4o-transcribe-diarize`, which stop working on 2027-02-26. Update every device that uses OpenAI before then.
:::

PodNotes 2.25.0 added ElevenLabs, OpenRouter, and OpenAI-compatible servers, and put clickable timestamps in transcripts of audio. It carries your setup over the first time it starts:

| Before | After |
| --- | --- |
| Speaker labels with Deepgram | **Deepgram** with **Nova-3**. Transcripts gain timestamps. |
| Speaker labels with OpenAI | **OpenAI** with **GPT Transcribe**. Transcripts lose their speaker labels. |
| No speaker labels, with an OpenAI key | **OpenAI** with **GPT Transcribe**. Transcripts stay plain text. |
| No key | **ElevenLabs** with **Scribe v3**, ready for when you add a key. |

### Get speaker labels back after OpenAI

- [ ] [Set up ElevenLabs, Deepgram, or OpenRouter](/transcription-providers/).
- [ ] In **Settings → PodNotes**, under **Transcripts**, check that **Speaker labels** is on.

If plain text is fine, turn **Speaker labels** off, so PodNotes stops telling you that OpenAI cannot add them.

## Replaced OpenRouter models

PodNotes offers a short list of OpenRouter models and swaps one out when a better version arrives:

| Earlier model | Offered now |
| --- | --- |
| **ElevenLabs Scribe v2** | **ElevenLabs Scribe v3**, from PodNotes 2.30.0 |
| **MAI-Transcribe 2** | **MAI-Transcribe 2.5**, from PodNotes 2.28.0 |

If you had selected one of the earlier models, PodNotes transcribes with **Grok STT 2.0** and says so in a notice. To use the newer version, select it under **Transcripts** in **Model**.

## Settings that moved or were removed

PodNotes 2.22.0 rebuilt the settings, and 2.25.0 rebuilt the transcript section.

| Earlier name | Now |
| --- | --- |
| **Search Podcasts** | **Add podcast** in [the PodNotes view](/podcasts/) |
| **Playlists** | The [Playlists page](/playlists/) in the PodNotes view |
| **Default Volume** | The volume button in the full player, which PodNotes remembers |
| **Cache podcast feeds**, **Cache duration (hours)**, **Clear cached feeds** | Gone. PodNotes always keeps a copy of each feed and refreshes it after six hours. **Refresh episodes** fetches at once. |
| **Skip backward length (s)**, **Skip forward length (s)** | **Skip back (s)**, **Skip forward (s)** |
| **Default Playback Rate** | **Default speed** |
| **Keep a queue of episodes you switch away from** | **Queue episodes I switch away from** |
| **Capture timestamp format** | **Timestamp template** |
| **Note creation file path**, **Note creation template** | **Episode note path**, **Episode note template** |
| **Feed note file path**, **Feed note template** | **Podcast note path**, **Podcast note template** |
| **Transcript file path** | **Transcript path** |
| **Speaker diarization** | **Speaker labels** |
| **Diarization provider** | **Transcription provider** and **Model** |
| **Episode download path** | **Download path** |
