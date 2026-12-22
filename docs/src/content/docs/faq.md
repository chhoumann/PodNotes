---
title: FAQ
slug: faq
description: Short answers about finding the player, adding podcasts, timestamps, sync, and transcription, with links to the full guides.
next: false
---

Find short answers to the questions PodNotes users ask most. Each answer links to the page that covers the topic in full.

## Setup and installation

### Where is the player?

Run **PodNotes: Show player** from the command palette, or select **Show PodNotes**, the podcast icon in the ribbon.

PodNotes opens by itself only once, on a new install. After that, Obsidian keeps the layout you left. The mini player at the bottom of the view opens the [full player](/player/). On a phone, see [Open the player](/mobile/#open-the-player).

### Why are some commands missing?

Most commands appear only while an episode is loaded, playing or paused. The capture commands and **PodNotes: Show player** are always there.

The transcribe commands also need an audio episode, and usually a connection. [Commands](/commands/) lists what each one needs.

### What changes when I update from an old version?

It depends on how old. [Upgrade PodNotes](/upgrade/) has a table that sends you to the parts that matter for your version. If you use PodNotes on several devices and one of them has 2.21.1 or earlier, update them all before you use any of them.

### How do I install a beta version or install manually?

Install a beta version with the BRAT plugin, or copy a release's files into your vault by hand.
[Other ways to install](/getting-started/#other-ways-to-install) has the steps for both.

## Podcasts and feeds

### Which podcasts can I add?

Any podcast with an RSS feed.
In the PodNotes view, select **Add podcast**, then search the Apple Podcasts directory by name, or paste an RSS feed URL or an Apple Podcasts show link.
A show missing from search can still work if you paste its RSS feed URL. See [Add and play podcasts](/podcasts/).

### Can I add Spotify exclusives or YouTube links?

No. PodNotes plays RSS feeds and cannot open Spotify or YouTube pages.
A show that exists only inside Spotify or another app has no feed to add. If the publisher also offers an RSS feed, add that feed.

### Can I use a private feed?

Yes, if your provider gives you a personal RSS feed address. Add the podcast with the whole address.
PodNotes cannot sign in to providers that require a browser login.
PodNotes keeps the private addresses it recognizes on each device, out of your synced vault, so you enter such an address once on each other device with **Set feed address**. See [Use private feeds](/private-feeds/).

### Can I annotate my own audio or video?

Yes. Play an audio or video file from your vault in PodNotes, then capture timestamps and create an episode note as with any episode.
See [Play your own audio and video](/local_files/#play-your-own-audio-and-video) for the steps and the file types PodNotes plays.

## Notes and timestamps

### Why are my timestamps plain text?

Your **Timestamp template** uses `{{time}}`, which was the default before PodNotes 2.21.0. In **Settings → PodNotes**, under **Notes**, change it to `- {{linktime}}` with a space at the end.

If it already says `{{linktime}}`, the episode has nothing to link to. See [Make timestamps clickable](/timestamps/#make-timestamps-clickable).

### Can I take notes on an episode I listen to in another app?

Yes. Add the podcast to PodNotes, then create the note from the episode's menu. The episode does not have to play. See [Create a note for another episode](/notes/#create-a-note-for-another-episode).
Timestamps come from the PodNotes player, so to capture them, play the episode in PodNotes.
For notes about a whole show, use a podcast note. See [Create a podcast note](/notes/#create-a-podcast-note).

### Do headset buttons control PodNotes?

Yes, on a computer. Play, pause, and skip work, and the previous-track button captures a timestamp. You can [change what the track buttons do](/player/#use-a-headset-or-media-keys).

On Android, Obsidian does not pass headset buttons to PodNotes. On an iPhone or iPad they should work, but nobody has tested them yet.

## Devices and sync

### Do downloads sync with my vault?

Downloads are files in your vault, so they sync only if your sync service includes them.
Syncing PodNotes' `data.json` alone does not move the audio or video. File types and size limits depend on your sync service.
See [Downloads on another device](/sync/#downloads-on-another-device).

### What happens to notes and links when I remove a download?

Your notes and timestamps stay.
Timestamp links point at the feed and the episode, so they stream the episode again while the feed still lists it.
Links to your own media files need only the file in your vault. See [Removed downloads and existing links](/sync/#removed-downloads-and-existing-links).

### Can I listen offline?

Yes, to episodes you downloaded and to your own media files. Offline, the PodNotes view shows **Offline**, and lists split into **Available offline** and **Needs a connection**. Podcast search and refreshing feeds need a connection. So does transcription, unless **OpenAI-compatible server** is selected and you can reach the server without the internet, such as one on your computer or your local network. See [Listen offline](/local_files/#listen-offline).

### Does playback progress sync between devices?

Yes, if your sync service includes plugin data. Pause on the device you leave, let sync finish, and the other device picks up from there. See [Use PodNotes on two devices](/sync/#use-podnotes-on-two-devices).

API keys and private feed addresses stay on each device. If a notice says PodNotes cannot save, see [Fix save problems](/save-problems/).

## Transcription

### Does transcription cost money?

Not when the podcast publishes its own transcript and you added the show. PodNotes saves that one for free.

To turn audio into text, PodNotes uses your own account with ElevenLabs, Deepgram, OpenRouter, or OpenAI, and that service bills you. A server you run yourself costs nothing per episode. See [Choose a transcription provider](/transcription-providers/).

### Which provider should I use?

Start with **ElevenLabs**. It is the default on new installs, labels speakers, adds timestamps, and fetches public episodes itself, so your device uploads nothing.
Choose **OpenRouter** if you already pay for AI models there, **Deepgram** if you have a Deepgram key, or **OpenAI-compatible server** to keep the audio on your own computer. **OpenAI** writes plain text without timestamps or speaker labels. See [Choose a transcription provider](/transcription-providers/).

### Why does my transcript have no speaker labels?

- **It came from the feed.** PodNotes keeps the names the publisher wrote, and many write none. To label voices yourself, [transcribe the audio instead](/transcripts/#transcribe-the-audio-instead).
- **Speaker labels** is off under **Transcripts** in **Settings → PodNotes**. Turn it on, delete the old note, and transcribe again.
- **Your model cannot label speakers.** [Models and speaker labels](/transcripts/#models-and-speaker-labels) lists the ones that can.
- **The model heard no difference.** The notice then ends with "returned none." Try another model.

### Why did my transcription fail?

Find the words from your notice below. The settings are under **Transcripts** in **Settings → PodNotes**.

#### Before anything was sent

- **"Select or create an ... API key"**: no key is linked for this service on this device. Link one in the **API key** row.
- **"The selected ... API key is not available on this device"**: your settings synced, but keys do not. Add the key on this device.
- **"Enter the address of your OpenAI-compatible server"**: **Server address** is empty or not valid. It needs `http://` or `https://`, and no user name or password.
- **"Enter a model for your OpenAI-compatible server"**: **Server model** is empty.
- **"This version of PodNotes cannot transcribe with ..."**: a newer PodNotes on another device chose this service. Update PodNotes here, or pick another service.
- **"The published transcript could not be fetched"** or **"could not be read"**: the podcast's own transcript is broken. To use the audio instead, run **PodNotes: Transcribe current episode from audio**.

#### Your account or key

- **"rejected the API key"**: the key was revoked, mistyped, or lacks permission. On ElevenLabs, a restricted key needs Speech to Text.
- **"is out of credit"**: add credit on the service's site, then try again.
- **"is limiting how fast your key may be used"**: wait a few minutes.
- **"does not offer the ... model to this API key"**: set **Model** back to the recommended one.
- **"under your ... privacy settings"**: your [OpenRouter privacy settings](https://openrouter.ai/settings/privacy) block that model. Change them there, or pick another model.

#### The connection or the service

- **"Could not reach ..."**: check your connection.
- **"could not reach the server at ..."**: check that your server runs and that the address is right. On a phone, use your computer's network address instead of `localhost`.
- **"has no ... model at that address"**: check **Server model**, and that **Server address** includes `/v1`.
- **"did not answer in a format PodNotes reads"**: the address is not a `/v1/audio/transcriptions` endpoint that speaks OpenAI's format.
- **"did not answer within 10 minutes"** (30 for Deepgram): PodNotes does not try again on its own, because the service may still finish and bill you. Wait a little, then run the command again.
- **"failed (HTTP ...)"**: the service had a problem. PodNotes tries up to three times. Try later, or switch services.

#### The episode

- **"could not fetch the episode"** or **"could not transcribe this audio"**: check that the episode plays in PodNotes, then try again or pick another model.
- **"found no speech in this episode"**: the service heard no words, as in music or silence.
