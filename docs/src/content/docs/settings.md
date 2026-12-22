---
title: Settings
slug: settings
description: A tour of PodNotes' settings with a picture of each section, what each setting does, and its default.
---

PodNotes works without touching a setting. When you want to change something, open **Settings → PodNotes**. This page follows that screen from top to bottom, and every picture shows a new install's defaults.

![Obsidian's settings window on the PodNotes tab, with the Playback and Headset and lock screen sections](/screenshots/settings.webp)

These are the ones people change most:

- **Default speed**, if you always listen at `1.5×`.
- **Timestamp offset (s)**, if you tend to press the button a few seconds late.
- **Episode note path**, to keep notes in a folder you already use.
- **Transcription provider**, to transcribe shows that publish no transcript.

To find a setting, type its name in the search field at the top of Obsidian's settings. Changes save on their own.

## Playback

![The Playback section: Skip back and Skip forward at 15 seconds, Default speed at 1×, and Queue episodes I switch away from turned on](/screenshots/settings-playback.webp)

- **Skip back (s)** and **Skip forward (s)** set how far the skip buttons, commands, and media keys jump. Both start at 15 seconds.
- **Default speed** is the speed each new episode starts at, from `0.75×` to `2×`. It leaves the episode that is playing alone. To change that one, use the speed button in [the player](/player/#change-the-speed).
- **Queue episodes I switch away from** is on. When you start another episode, the one you leave goes to the top of the queue, and when an episode ends, the next one plays. Turn it off to [fill the queue only by hand](/playlists/#turn-off-the-automatic-queue).

## Headset and lock screen

![The Headset and lock screen section: Previous track captures a timestamp, and Next track goes forward by the skip length](/screenshots/settings-headset.webp)

Your headset's track buttons can do something more useful than change tracks. By default, **Previous track** captures a timestamp, so you can save a moment without looking at the screen.

- **Previous track** can be **Capture timestamp**, **Back by the skip length**, or **Previous chapter**.
- **Next track** can be **Forward by the skip length**, **Next in queue**, **Next chapter**, or **Capture timestamp**.

These buttons do not reach PodNotes on Android. See [Use a headset or media keys](/player/#use-a-headset-or-media-keys).

## Notes

The first half of this section decides what a captured timestamp looks like.

![The first rows of the Notes section: Timestamp template with a preview, Timestamp offset, and QuickAdd choice](/screenshots/settings-timestamps.webp)

- **Timestamp template** is the text each capture inserts. The default, `- {{linktime}}` and a space, makes a list item with a link. The preview shows the result for the loaded episode. See [Change what a capture inserts](/timestamps/#change-what-a-capture-inserts).
- **Timestamp offset (s)** moves every capture back by this many seconds. It starts at 0. Try 5 if you often react late.
- **QuickAdd choice** hands each capture to [QuickAdd](/QuickAdd/#capture-with-quickadd), for example to add a comment. Leave it empty to insert the timestamp directly.

The second half decides where notes go and what they contain.

![Episode note path with a preview of the resulting file, and Episode note template with the default properties and tags](/screenshots/settings-note-files.webp)

- **Episode note path** starts as `PodNotes/{{podcast}}/{{title}}.md`. The line under its name shows where one of your own episodes would go.
- **Episode note template** is the content of each new episode note. See [Change what notes contain](/notes/#change-what-notes-contain).
- **Podcast note path** and **Podcast note template** do the same for a note about a whole show. The path starts as `PodNotes/Podcasts/{{podcast}}.md`.

[Template tags](/templates/) lists every `{{tag}}` you can use. A new path or template applies to new notes and leaves your old ones as they are.

## Transcripts

Nothing here is needed for transcripts that a podcast publishes itself. Those are free. These settings are for turning audio into text.

![The Transcripts section with ElevenLabs selected, its API key, the Scribe v3 model, speaker labels, and the transcript path and template](/screenshots/transcript-settings.webp)

- **Transcription provider** is the service that transcribes. New installs start with **ElevenLabs**. The others are **Deepgram**, **OpenRouter**, **OpenAI**, and **OpenAI-compatible server**. [Choose a transcription provider](/transcription-providers/) compares them.
- The **API key** row links your key for that provider. Obsidian keeps it in secret storage on this device, so add it on each device where you transcribe.
- **Model** starts on the provider's recommended model, and most people can leave it there.
- **Server address** and **Server model** replace **Model** when you select **OpenAI-compatible server**.
- **Speaker labels** is on, and numbers the voices `1`, `2`, `3`. If the model you chose cannot tell speakers apart, the row says so.
- **Speaker label format** sets the text before each turn. It starts as `**{{speaker}}:**` and a space.
- **Transcript paragraph length** sets how much text each timestamp covers, from **Per segment** to **Default (~30-60s)**. See [Change the paragraph length](/transcripts/#change-the-paragraph-length).
- **Transcript path** starts as `transcripts/{{podcast}}/{{title}}.md`. Keep `.md` at the end, because PodNotes does not add it.
- **Transcript template** is the content of each new transcript note.

## Downloads

![The Downloads section: Download path with a preview of the file it makes](/screenshots/settings-downloads.webp)

**Download path** starts as `PodNotes/{{podcast}}/{{title}}`, and PodNotes adds the file extension. Keep `{{title}}` in it. Without it, two episodes can want the same file, and the second download fails. See [Download an episode](/local_files/#download-an-episode).

## Library

![The Library section: Import OPML, Export OPML with a file name, and Latest episodes per podcast at 10](/screenshots/settings-library.webp)

- **Import OPML** adds the shows from another podcast app's export file. See [Import podcasts from OPML](/import_export/#import-podcasts-from-opml).
- **Export OPML** saves the list of your shows as a file in your vault. It holds private feed addresses as plain text, so be careful where you share it.
- **Latest episodes per podcast** sets how many recent episodes of each show appear under **Latest episodes**, from 1 to 75. It starts at 10.

## Import and export

![The Import and export section: Import settings, Include API keys turned off, and Export settings with a file name](/screenshots/settings-transfer.webp)

- **Export settings** saves your preferences, templates, podcasts, playlists, queue, favorites, and progress to a file in your vault.
- **Import settings** replaces your preferences and lists with the ones in a file, after you confirm. Your own progress, downloads, and local files stay.
- **Include API keys** is off, and turns itself off again each time you open this tab. With it on, the export holds your keys as plain text, so treat the file like a password.

[Back up or move your settings](/import_export/#back-up-or-move-your-settings) explains both.

## When changes save

A toggle or a dropdown saves at once. A text or number field saves half a second after you stop typing, or when you leave the field or close the settings. If you quit Obsidian in the middle of typing, PodNotes keeps the last value it saved.

## Settings that moved or were removed

PodNotes 2.22.0 rebuilt this screen, and 2.25.0 rebuilt its transcript section. If you follow an older guide, look here.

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
