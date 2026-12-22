---
title: Transcribe episodes
slug: transcripts
description: Read a podcast's own transcript in the player, save it as a note for free, or turn the audio into text with a transcription service.
---

Read what is being said while you listen, jump to any line, and keep the whole transcript as a note you can search and link to.

Many podcasts publish a transcript in their feed. PodNotes shows and saves those for free, with no account or key. For the rest, it sends the audio to [a service you choose](/transcription-providers/).

## Read the transcript in the player

1. Play an episode and open the full player.
2. Select **Transcript**.
3. Select any line to play from that moment.

![The full player's Transcript panel with speaker names, times, and the current line highlighted](/screenshots/transcript.webp)

The panel follows along as the episode plays. Select **Find in transcript**, the magnifier, to search it. **Save as note** keeps the feed's transcript as a note. [Read the transcript](/player/#read-the-transcript) covers every control.

This clip selects a line to jump to its time, then searches for "walk":

![The full player's Transcript panel: a selected line plays from its time, and a search for walk shows only the lines that contain it](/videos/transcript.mp4)

## Transcribe an episode

1. Play an audio episode. You can pause it.
2. From the command palette (`Ctrl+P`, or `Command+P` on macOS), run **PodNotes: Transcribe current episode**.

PodNotes looks for the feed's own transcript first and saves that one for free. If there is none, it sends the audio to the service you chose, and you can keep listening while it works. The finished note opens on its own.

![A saved transcript note with clickable timestamps and numbered speaker labels](/screenshots/transcript-note.webp)

If you have not set up a service yet, nothing is sent or billed. A notice tells you what is missing. [Choose a transcription provider](/transcription-providers/) takes a few minutes.

### Transcribe the audio instead

A feed's transcript can be rough or lack speaker names. To make your own from the audio:

1. Rename, move, or delete the transcript note you already saved. PodNotes never overwrites one.
2. Run **PodNotes: Transcribe current episode from audio**.

This always uses your service, and a cloud service bills your account for it.

## Timestamps in transcripts

Each paragraph starts with its time, as a link that plays the episode from there. PodNotes takes the look from **Timestamp template**, so if yours uses `{{time}}`, the times are plain text.

Under the hood, a transcript note looks like this:

```md wrap
[00:00:00](obsidian://podnotes?...) **1:** Why do so many writers say the sentence only came together once they stood up from the desk?

[00:00:08](obsidian://podnotes?...) **2:** At a desk your eyes stay fixed on the page, and the argument narrows to whatever is already in front of you.
```

Transcripts from **OpenAI**, and from servers that return text only, have no times. Neither do some feed transcripts. When a feed offers several formats, PodNotes picks WebVTT first, then SRT, JSON, HTML, and plain text.

## Speaker labels

In transcripts of audio, PodNotes numbers the voices `1`, `2`, `3` in the order they first speak. In a feed's transcript, it keeps the names the publisher wrote, such as **Maya Lind:**.

Labels are on by default. To turn them off, go to **Transcripts** in **Settings → PodNotes** and turn off **Speaker labels**.

### Models and speaker labels

| Labels speakers | Does not |
| --- | --- |
| **ElevenLabs**: **Scribe v3** | **OpenAI**: **GPT Transcribe** |
| **Deepgram**: **Nova-3** | **OpenAI-compatible server**: any model |
| **OpenRouter**: **Grok STT 2.0**, **ElevenLabs Scribe v3**, **MAI-Transcribe 2.5** | **OpenRouter**: **Voxtral Mini Transcribe 3**, **Qwen3 ASR 1.7B** |

With a model that cannot label speakers, PodNotes still saves the transcript, and a notice says the labels are missing.

### Long episodes on OpenRouter

**ElevenLabs** and **Deepgram** take a whole episode at once, so a voice keeps its number from start to finish. PodNotes splits long uploads to **OpenRouter** into parts of 30 minutes, or 15 for the smaller models. With parts, one person can get more than one number:

- **Grok STT 2.0** hears the voices again at the end and matches them, so an MP3 episode usually keeps one number per person.
- **ElevenLabs Scribe v3** and **MAI-Transcribe 2.5** start new numbers in each part. **ElevenLabs Scribe v3** avoids that when a public episode is 30 minutes or shorter, because it goes in one request.

When voices could not be matched, a notice says so. For a long interview, pick **ElevenLabs** or **Deepgram**.

### Change the speaker label format

1. In **Settings → PodNotes**, under **Transcripts**, turn on **Speaker labels**.
2. In **Speaker label format**, enter the text to put before each turn, such as `**Speaker {{speaker}}:**` and a space.

`{{speaker}}` becomes the number or the name. Feed transcripts use this format too, even with **Speaker labels** off.

## Change the paragraph length

Shorter paragraphs give you more places to play from. Under **Transcripts**, set **Transcript paragraph length**:

| Choice | A paragraph ends |
| --- | --- |
| **Default (~30-60s)** | At the first sentence end after 30 seconds, or after 60 seconds |
| **Short (~8-20s)** | At the first sentence end after 8 seconds, or after 20 seconds |
| **Sentences (~5-30s)** | At the first sentence end after 5 seconds, or after 30 seconds |
| **Per segment** | After each line that the feed or service returns |

A new speaker or a long pause always starts a new paragraph. The setting applies to transcripts you save from now on. To redo an old one, delete its note and transcribe again.

## Change where transcripts go and what they contain

**Transcript path** and **Transcript template** are also under **Transcripts**. The path starts as `transcripts/{{podcast}}/{{title}}.md`. Keep `.md` at the end. In the template, `{{transcript}}` is the transcript itself, and [Transcript and timestamp tags](/templates/#transcript-and-timestamp-tags) lists the rest.

## Limits

- **Video:** PodNotes transcribes audio only. The **Transcript** panel still shows a video's feed transcript.
- **Shows you have not added:** PodNotes uses a feed's transcript only for shows in your library. For others, and for local files, it transcribes the audio.
- **Offline:** cloud services and feed transcripts need a connection. **PodNotes: Transcribe current episode from audio** still works with a server you can reach, such as one on your own computer.
- **A broken feed transcript:** PodNotes shows a notice and stops. It never switches to a paid service without asking you.
- **A failed part:** if one part of a split episode fails, the note has `[Error transcribing chunk N]` in its place. Delete the note and run the command again.

If you got an error notice, look it up in [Why did my transcription fail?](/faq/#why-did-my-transcription-fail)
