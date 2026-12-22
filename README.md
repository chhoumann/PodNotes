<h1 align="center">
  <a href="https://podnotes.obsidian.guide">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/readme/hero-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/readme/hero-light.svg">
      <img src="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/readme/hero-light.svg" width="880" alt="PodNotes. Podcasts, with your notes open in Obsidian.">
    </picture>
  </a>
</h1>

PodNotes is a podcast player inside Obsidian. Play your shows beside whatever you are writing, read along with the transcript, and save any moment to your notes with one command.

[Install](https://obsidian.md/plugins?id=podnotes) · [Documentation](https://podnotes.obsidian.guide) · [Release notes](https://github.com/chhoumann/PodNotes/releases)

<p align="center">
  <a href="https://podnotes.obsidian.guide">
    <picture>
      <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/hero-phone-dark.webp">
      <source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/hero-phone.webp">
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/demo-dark.gif">
      <img src="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/demo.gif" width="880" alt="Capturing a timestamp from the command palette into an episode note, while PodNotes plays the episode in the right sidebar">
    </picture>
  </a>
</p>

## Get started

You need Obsidian 1.13.4 or later, on a computer or a phone.

1. In Obsidian, open **Settings → Community plugins** and select **Browse**. Search for PodNotes, then select **Install** and **Enable**.
2. In the PodNotes view, type a show's name or paste its RSS feed URL, and select the show.
3. Select an episode to play it.
4. In a note, run **PodNotes: Capture Timestamp** from the command palette.

You get a line like `- 00:12:41` that plays the episode from that second. [Getting started](https://podnotes.obsidian.guide/getting-started/) covers the rest in about five minutes.

## What it does

- **A full podcast app.** Chapters, speed, a queue, playlists, downloads, and OPML import. [Private feeds](https://podnotes.obsidian.guide/private-feeds/) and your own audio and video files work too.
- **Notes for every episode.** A template you control fills in the show, date, artwork, and a link that resumes playback. [Browse them as a table](https://podnotes.obsidian.guide/notes/#browse-your-notes-with-bases) with Obsidian Bases.
- **Transcripts beside the player.** Read along, select a line to jump to it, and save the whole transcript as a note. It is free when the podcast publishes one.
- **iOS and Android.** The [same player and notes](https://podnotes.obsidian.guide/mobile/) on your phone, with a capture button in the editor toolbar.
- **Automation.** Commands, a [JavaScript API](https://podnotes.obsidian.guide/api/), and [QuickAdd](https://podnotes.obsidian.guide/QuickAdd/).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/transcript-dark.webp">
    <img src="https://raw.githubusercontent.com/chhoumann/PodNotes/HEAD/docs/public/screenshots/transcript.webp" width="720" alt="The full player with the episode's transcript beside it, following along line by line">
  </picture>
</p>

## Transcribe a show that has no transcript

PodNotes can send the audio to a service you choose, with your own key. You pay that service, and PodNotes charges nothing.

| Service | Models | Timestamps | Speaker labels |
| --- | --- | --- | --- |
| ElevenLabs (default) | Scribe v3 | Yes | Yes |
| Deepgram | Nova-3 | Yes | Yes |
| OpenRouter | Grok STT 2.0, ElevenLabs Scribe v3, MAI-Transcribe 2.5 | Yes | Yes |
| OpenRouter | Voxtral Mini Transcribe 3, Qwen3 ASR 1.7B | Yes | No |
| OpenAI | GPT Transcribe | No | No |
| Your own OpenAI-compatible server | Any it offers, such as Whisper | If it returns them | No |

[Choose a transcription provider](https://podnotes.obsidian.guide/transcription-providers/) compares them and walks through each setup.

## Your data

Your notes are Markdown files in your vault. API keys, and the private feed addresses that PodNotes recognizes, stay in Obsidian's secret storage on each device and out of your synced files. [Sync between devices](https://podnotes.obsidian.guide/sync/) explains what travels with your vault.

## Help and contributing

Look in the [FAQ](https://podnotes.obsidian.guide/faq/) first, or [open an issue](https://github.com/chhoumann/PodNotes/issues/new/choose) to report a bug or suggest an idea. To work on PodNotes itself, read [CONTRIBUTING.md](CONTRIBUTING.md).

PodNotes is free and open source under the [MIT license](LICENSE). If it helps you, you can [support its development](https://www.buymeacoffee.com/chhoumann).
