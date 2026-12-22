---
title: Use PodNotes on your phone
slug: mobile
description: Play podcasts, capture timestamps, and listen offline in Obsidian on iOS and Android, and know what works differently on a phone.
---

PodNotes runs in Obsidian on iOS and Android with the same player, notes, and library as on a computer. Set up one capture button, and you can save a moment with a tap.

![The full player on a phone, with artwork, chapters, and the Timestamp button](/screenshots/phone-player.webp) ![The transcript panel on a phone, with the line being spoken highlighted](/screenshots/phone-transcript.webp)

To install it, follow [Install PodNotes](/getting-started/#install-podnotes). The steps are the same on a phone.

## Open the player

PodNotes opens in the sidebar on the right. The pictures here show only PodNotes, without the strip of your note beside it.

1. Pull down on a note to open the command palette.
2. Run **PodNotes: Show player**.

After that, swipe left from the right edge of the screen to bring it back. If the sidebar shows something else, select **Podcast Player** in its view picker. The menu button in the bottom bar also has **Show PodNotes**.

The down arrow at the top left closes the full player and shows your library. To return to your note, tap outside the sidebar.

![The Library on a phone, with the queue, playlists, and a grid of podcast covers](/screenshots/phone-library.webp) ![The Queue page on a phone, with a grip on each episode](/screenshots/phone-queue.webp)

## Add a capture button to the editor toolbar

Obsidian shows a toolbar above the keyboard while you edit. Put PodNotes in it once:

1. Open **Settings → Interface** and select **Configure mobile toolbar**.
2. Select **Add a command...** under **Manage toolbar options**.
3. Select **PodNotes: Capture Timestamp**. Its button is a clock.

Now play an episode, tap into a note, and tap the clock, which has a ring around it here. PodNotes inserts the time as a link at your cursor, and the notice has **Undo**.

![An episode note on a phone, with captured timestamps and the clock button first in the editor toolbar](/screenshots/phone-note.webp)

You can add **PodNotes: Capture Last 10 Seconds** and **PodNotes: Capture Last 20 Seconds** the same way, to mark a passage instead of a moment.

## Take notes on a walk

You do not need a note open to capture. The clock button in the mini player and **Timestamp** in the full player both work from the PodNotes view.

1. Before you leave, download the episode over Wi-Fi.
2. Play it, and tap **Timestamp** whenever something is worth keeping.
3. When you get back, pause, and let your vault sync.
4. On your computer, open the episode's note and write around the timestamps. Select one to hear that moment again.

With no note open for editing, captures go to the end of the episode's own note, and PodNotes creates it if it does not exist. [Choose where a timestamp goes](/timestamps/#choose-where-a-timestamp-goes) has the full order.

## Use the player by touch

| To | Do this |
| --- | --- |
| Move through the episode | Drag along the progress bar |
| Jump to a chapter or a line | Tap it in **Chapters** or **Transcript** |
| Open an episode's menu | Tap the three dots at the end of its row |
| Reorder the queue | Drag an episode by the six dots on its left |
| Fill the screen with a video | Tap the button at its bottom right. An iPhone then shows its own video player. |

A note you open from the player takes the place of the last note you used, because a phone shows one at a time.

This clip drags an episode to the top of the queue and checks **Up next**:

![On a phone, an episode moves from the bottom of the Queue page to the top, and the full player's Up next panel lists it first](/videos/queue-reorder.mp4)

## Download an episode

1. Tap the three dots at the end of the episode's row.
2. Select **Download**, and wait for the notice that says it finished.

PodNotes writes the file to your vault in small pieces, so a long episode does not have to fit in your phone's memory. It refuses files over 2 GB. An episode that is already playing keeps playing.

Offline, PodNotes shows what you can play under **Available offline** and the rest under **Needs a connection**. Captures and notes work as usual.

![Latest episodes on a phone without a connection, split into Available offline and Needs a connection](/screenshots/phone-offline.webp)

Downloads are files in your vault, so your sync service may copy them to your other devices. See [Downloads and local files](/local_files/).

## Switch apps without losing your place

PodNotes saves your position the moment Obsidian goes into the background, because iOS and Android can close an app there without warning. When you come back, the episode is loaded where you left it.

## Control playback from a headset or the lock screen

- **Android:** headset buttons and lock screen controls do not reach PodNotes, because Obsidian does not pass them on. Capture with the toolbar button instead.
- **iPhone and iPad:** they should work as on a computer, but nobody has tested them yet. [Tell us](https://github.com/chhoumann/PodNotes/issues) if you do.

[Use a headset or media keys](/player/#use-a-headset-or-media-keys) lists what each button does and how to change it.

## Share an episode

Run **PodNotes: Copy universal episode link to clipboard** while an episode is loaded. It copies a pod.link address that opens in whichever podcast app the other person uses.

## Transcribe on your phone

Transcripts that a podcast publishes work with no setup. To transcribe audio:

- Add your API key on the phone too, under **Transcripts** in **Settings → PodNotes**. Keys stay on each device.
- To save mobile data, pick **ElevenLabs** or **Deepgram**. They fetch a public episode themselves. Most other models need your phone to download and upload the audio. [Who fetches the audio](/transcription-reference/#who-fetches-the-audio) says which.
- If you run your own server, enter your computer's network address, such as `http://192.168.1.20:8000/v1`. On a phone, `localhost` means the phone.

## Set up a second device

Your podcasts, progress, queue, and settings arrive with your vault if you sync plugin data. Two things stay on each device, so add them on the phone once:

- [API keys](/transcription-reference/#api-keys-across-devices-and-backups)
- [Private feed addresses](/private-feeds/#use-a-private-feed-on-another-device)

Before you switch devices, pause and let sync finish. See [Use PodNotes on two devices](/sync/#use-podnotes-on-two-devices).

## Limits on phones

- A file that plays on your computer can fail on a phone that lacks its codec.
- An episode you downloaded on another device plays only after its file has synced to this one.
- Most PodNotes commands show up only while an episode is loaded. The capture commands are always there.
