---
title: Settings
slug: settings
description: Every PodNotes setting in the order you see it, with what it does and where it starts.
---

PodNotes works without touching a setting. When you want to change something, open **Settings → PodNotes**.

![Obsidian's settings window on a new install, open on PodNotes, with the Playback and Headset and lock screen sections](/screenshots/settings.webp)

Changes save on their own. To find a setting, type its name in the search field at the top left.

## Playback

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Skip back (s)** | How far the back button, command, and media key jump | 15 |
| **Skip forward (s)** | The same, going forward | 15 |
| **Default speed** | The speed each new episode starts at. Change the one that is playing [in the player](/player/#change-the-speed). | `1×` |
| **Queue episodes I switch away from** | Keeps the episode you leave at the top of the queue, and plays the next one when an episode ends | On |

## Headset and lock screen

Your headset's track buttons can save a moment without you looking at the screen. They do not reach PodNotes on Android.

| Setting | What the button can do | Starts as |
| --- | --- | --- |
| **Previous track** | Capture a timestamp, skip back, or go to the previous chapter | **Capture timestamp** |
| **Next track** | Skip forward, play the next in the queue, go to the next chapter, or capture a timestamp | **Forward by the skip length** |

## Notes

What you type in **Timestamp template** decides what each capture writes. The line above the field shows the result.

![The Timestamp template setting: under its name, a preview shows the link 00:38:14, and the field holds a list marker and the linktime tag](/screenshots/settings-timestamp.webp)

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Timestamp template** | The text each capture inserts. See [example templates](/timestamps/#example-templates). | `- {{linktime}}` and a space |
| **Timestamp offset (s)** | Moves every capture back, for when you react late. Try 5. | 0 |
| **QuickAdd choice** | Hands each capture to [QuickAdd](/QuickAdd/#capture-with-quickadd), for example to add a comment | None |
| **Episode note path** | Where new episode notes go. The line under its name shows the path for one of your episodes. | `PodNotes/{{podcast}}/{{title}}.md` |
| **Episode note template** | What a new episode note contains | [The default template](/templates/#default-episode-note-template) |
| **Podcast note path** | Where the note for a whole show goes | `PodNotes/Podcasts/{{podcast}}.md` |
| **Podcast note template** | What that note contains | [Its default](/templates/#podcast-note-tags) |

A template is plain Markdown with tags in it. PodNotes fills in the tags when it creates the note:

![The Episode note template setting, with properties and tags such as podcastlink and episodelink](/screenshots/settings-note-template.webp) ![The top of a finished episode note, with its properties, artwork, and resume link filled in](/screenshots/episode-note.webp)

A new path or template applies to new notes. [Template tags](/templates/) lists every tag.

## Transcripts

You need these only to turn audio into text. Transcripts that a podcast publishes are free and need no setup.

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Transcription provider** | The service that does it. See [which one to choose](/transcription-providers/). | **ElevenLabs** |
| **API key** | Links your key for that service, on this device only | None |
| **Model** | Which of the service's models to use | The recommended one |
| **Server address**, **Server model** | Shown for **OpenAI-compatible server**, in place of **Model** | Empty |
| **Speaker labels** | Numbers the voices `1`, `2`, `3` | On |
| **Speaker label format** | The text before each turn | `**{{speaker}}:**` and a space |
| **Transcript paragraph length** | How much text each timestamp covers. See [the choices](/transcripts/#change-the-paragraph-length). | **Default (~30-60s)** |
| **Transcript path** | Where transcripts go. Keep `.md` at the end. | `transcripts/{{podcast}}/{{title}}.md` |
| **Transcript template** | What a transcript note contains | Title, podcast, date, transcript |

## Downloads

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Download path** | Where [downloaded episodes](/local_files/#download-an-episode) go. PodNotes adds the file extension. Keep `{{title}}`, or two episodes can want the same file. | `PodNotes/{{podcast}}/{{title}}` |

## Library

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Import OPML** | Adds the shows from [another app's export file](/import_export/#import-podcasts-from-opml) | |
| **Export OPML** | Saves the list of your shows as a file in your vault | `PodNotes_Export.opml` |
| **Latest episodes per podcast** | How many recent episodes of each show **Latest episodes** lists, from 1 to 75 | 10 |

:::caution[An OPML file can hold private feed addresses]
**Export OPML** writes every feed address as plain text, including the ones you pay for. Anyone with the file can listen on your account. Delete it once you have imported it elsewhere.
:::

## Import and export

| Setting | What it does | Starts as |
| --- | --- | --- |
| **Import settings** | Replaces your preferences and lists with the ones in a file, after you confirm. Your own progress, downloads, and local files stay. | |
| **Include API keys** | Adds this device's keys to the next export | Off |
| **Export settings** | Saves your preferences, templates, podcasts, lists, and progress as a file in your vault | `PodNotes_Settings.json` |

:::caution[Exported API keys are plain text]
With **Include API keys** on, anyone who gets the file can spend money on your accounts. The file sits in your vault, so it can sync to other devices and other plugins can read it. Delete it when you are done.
:::

[Back up or move your settings](/import_export/#back-up-or-move-your-settings) walks through both.

## Find a setting by its old name

If a guide mentions a setting you cannot find, it may have a new name. [Settings that moved or were removed](/upgrade/#settings-that-moved-or-were-removed) lists them all.
