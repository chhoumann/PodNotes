---
title: Upgrade PodNotes
slug: upgrade
description: What to do when you update PodNotes from an older version, and what changes for your devices, notes, settings, and transcripts.
---

Most updates need nothing from you. If you skipped a few versions, find yours here and read only the sections it names.

| You have | Read |
| --- | --- |
| 2.21.1 or earlier | The whole page, starting with [Update every device first](/upgrade/#update-every-device-first) |
| 2.22.0 to 2.24.0 | [Transcription in 2.25.0](/upgrade/#transcription-in-2250) and [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models) |
| 2.25.0 to 2.29.3 | [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models), if you transcribe with OpenRouter |

Your version is next to PodNotes in **Settings → Community plugins**.

## Update every device first

Since 2.22.0, PodNotes merges the changes your devices make. Older versions overwrite the shared file instead, so one device you forgot can wipe changes from the others. If you use one device, back up and update it, and move on.

1. On each device, copy `.obsidian/plugins/podnotes/data.json` to a folder outside your vault. [Fix save problems](/save-problems/) says how to find it.
2. In **Settings → Community plugins**, select **Check for updates**.
3. Next to PodNotes, select **Update**.
4. Check the version before you use PodNotes on that device, and let sync finish everywhere.

Obsidian Sync can update plugins for you, so a device may already have the new version when you get to it.

## The redesign in 2.22.0

The view, the player, and the settings all changed. Your library, notes, and links stay.

### Find your way around

- **Add podcast** in the PodNotes view replaces the search in settings.
- **Podcast options** on a show's page removes the show or creates its note.
- The [queue and playlists](/playlists/) have their own pages.
- The mini player at the bottom opens the [full player](/player/), with chapters, transcript, and queue.
- The view opens by itself only once, on a new install. After that, run **PodNotes: Show player**.

### Check your settings

Many settings have new names. [Settings that moved or were removed](/settings/#settings-that-moved-or-were-removed) lists them. Volume now lives in the player, and PodNotes starts with the **Default Volume** you had.

### Set private feed addresses again

PodNotes moves the private feed addresses it recognizes, such as Supercast or Substack ones, out of the synced file and into each device's secret storage. The device you update first keeps working. On each other device, the show says **Address not on this device**, and you [enter the address once](/private-feeds/#use-a-private-feed-on-another-device). Copy it from your podcast provider, because PodNotes does not show it.

### Check your notes

- Notes from before 2.22.0 lack the properties that let PodNotes find a note after you rename or move it. Read [How PodNotes finds a note](/notes/#how-podnotes-finds-a-note) before you reorganize them.
- Your own episode note template stays as it is, and can leave an empty resume link in some notes. [Update the resume link](/notes/#update-the-resume-link-in-an-existing-template) fixes that.
- If captures come out as plain text, [make timestamps clickable](/timestamps/#make-timestamps-clickable).

### Check your backups

Old settings files and copies of `data.json` keep any private addresses and keys they held, so store them safely. After you import one, some private shows may need **Set feed address** again.

## Transcription in 2.25.0

PodNotes 2.25.0 added ElevenLabs, OpenRouter, and OpenAI-compatible servers, and put clickable timestamps in transcripts of audio.

OpenAI shuts down `whisper-1` and `gpt-4o-transcribe-diarize` on 2027-02-26, so PodNotes moved OpenAI to **GPT Transcribe**. That model writes plain text, without timestamps or speaker labels. Update every device that uses OpenAI before that date.

PodNotes carries your setup over the first time it starts:

| Before 2.25.0 | After the update |
| --- | --- |
| Speaker labels with Deepgram | **Deepgram** with **Nova-3**. Transcripts gain timestamps. |
| Speaker labels with OpenAI | **OpenAI** with **GPT Transcribe**. Transcripts lose their speaker labels. |
| No speaker labels, with an OpenAI key | **OpenAI** with **GPT Transcribe**. Transcripts stay plain text. |
| No key | **ElevenLabs** with **Scribe v3**, ready for when you add a key. |

Your transcript path, template, and label format stay.

### Get speaker labels back after OpenAI

1. [Set up ElevenLabs, Deepgram, or OpenRouter](/transcription-providers/).
2. In **Settings → PodNotes**, under **Transcripts**, check that **Speaker labels** is on.

If plain text is fine, turn **Speaker labels** off, so PodNotes stops telling you that OpenAI cannot add them.

## Replaced OpenRouter models

PodNotes offers a short list of OpenRouter models and swaps one out when a better version arrives:

| Earlier model | Offered now |
| --- | --- |
| **ElevenLabs Scribe v2** | **ElevenLabs Scribe v3**, from PodNotes 2.30.0 |
| **MAI-Transcribe 2** | **MAI-Transcribe 2.5**, from PodNotes 2.28.0 |

If you had selected one of the earlier models, PodNotes transcribes with **Grok STT 2.0** and says so in a notice. To use the newer version, select it under **Transcripts** in **Model**.
