---
title: Use the player
slug: player
description: Play, pause, skip, and change the speed in the mini player and the full player, and use the Chapters, Transcript, and Up next panels.
---

Control playback from the mini player at the bottom of the PodNotes view, or from the full player over it. Playback keeps going while you browse, change settings, or close the PodNotes view.

## Open the full player

When you select an episode in a list, PodNotes plays it and opens the full player over the view. When you select the episode that is already loaded, PodNotes opens the full player without changing playback. If the episode is paused, select **Play** there. To open the full player again later, do one of these:

- Select the mini player's episode title or artwork.
- Run **PodNotes: Show player** from the command palette (`Ctrl+P`, or `Command+P` on macOS).

To close the full player, select **Collapse player**, the down arrow at the top left, or press `Escape`. The episode keeps playing, and the mini player shows it.

## Use the mini player

The mini player sits at the bottom of every page of the view while an episode is loaded. It shows the episode, its podcast, and the time left.

- In a narrow view, such as the sidebar or a phone, a thin line above it shows the progress. It has **Capture timestamp**, the clock button, and **Play** or **Pause**.
- In a wide view, it shows the elapsed time, a progress bar, and the time left, then **Timestamp** and **Play** or **Pause**.

The capture button inserts a timestamp into your note. See [Capture timestamps](/timestamps/).

## Control playback

![The full player in the sidebar: artwork, title, a progress bar split into chapters, playback controls, Timestamp and Open note, and the panel buttons](/screenshots/player.webp)

From top to bottom, the full player shows:

- The artwork, the episode title, and the podcast's name. Select the artwork to read the episode's description, or the podcast's name to open its page.
- The progress bar. Drag it, or select a point on it, to move there. With chapters, the bar has a gap at the start of each chapter.
- The elapsed time, the current chapter, and the time left. Select the chapter's title to open **Chapters**.
- The speed, such as `1.25×`, the skip buttons, **Play** or **Pause**, and the volume button.
- **Timestamp** and **Create note** or **Open note**.
- **Chapters**, **Transcript**, and **Up next**. See [Use the panels](/player/#use-the-panels).

The skip buttons show their length in seconds. They move back by **Skip back (s)** and forward by **Skip forward (s)**, 15 seconds by default. Change both under **Playback** in **Settings → PodNotes**.

The volume button opens a slider. PodNotes uses one volume for every episode and keeps it when Obsidian restarts.

**Episode options**, the three-dot button at the top right, opens the [episode menu](/podcasts/#episode-menu-reference), without **Play** and **Mark as played**. Select **Show description** there to read the description when a panel covers the artwork.

### Change the speed

1. In the full player, select the speed button.
2. Select a speed from `0.75×` to `2×`.

The speed lasts until a different episode loads. That episode, and the first one after Obsidian starts, plays at **Default speed**, which you set under **Playback** in **Settings → PodNotes**. **PodNotes: Increase playback rate** and **PodNotes: Decrease playback rate** change the speed by 0.1, from `0.5×` to `4×`. See [Commands](/commands/#increase-playback-rate).

## Take notes from the player

- **Timestamp** inserts the playback time as a link in your note, and reads **Added** for a moment. See [Capture timestamps](/timestamps/).
- **Create note** creates the episode's note and opens it. Once the note exists, the button reads **Open note**. See [Create episode notes](/notes/).

Except on a phone, a note that you open from the player opens next to the PodNotes view, so the player stays in sight. The **Transcript** panel's **Save as note** and **Open note** open the note the same way. See [Where a note opens](/notes/#where-a-note-opens).

## Use the panels

The full player has three panels:

- **Chapters** lists the episode's chapters. It appears only when the episode has chapters.
- **Transcript** shows the transcript that the episode's feed publishes, or else the episode's saved transcript note.
- **Up next** shows the queue.

In a narrow view, the panel buttons are at the bottom of the full player. Select one to show its panel in place of the artwork, and select it again to hide the panel. In a wide view, such as a tab in the main area, the panels are tabs beside the player.

### Chapters

Each chapter shows its start time and title, and the current chapter is highlighted. Select a chapter to play from its start.

The chapters come from the chapters file in the episode's feed. Without one, PodNotes reads the chapters that many hosts embed in an episode's MP3 file, and it asks for only the start of the file to find them. After a restart, it waits until you select **Play**. Episodes that you play from your vault get no chapters this way.

### Read the transcript

The panel loads the transcript that the episode's feed publishes. Its top line reads **Feed transcript** and **Free**. When the feed publishes no transcript, or its transcript does not load, the panel shows the episode's transcript note from **Transcript path** instead, and its top line reads **Saved note**. The note's lines play from the times its timestamp links point to. A note without times shows as paragraphs you can read and search.

![The Transcript panel of the full player, with timed lines, speaker names, and the current line highlighted](/screenshots/transcript.webp)

- Select a line to play from that moment. Lines without a time cannot be selected.
- The panel highlights the line being spoken and scrolls with it. When you scroll yourself, it stops following. Select **Follow** to go back to the current line.
- To search, select **Find in transcript**, the magnifier, and type. The panel shows only the lines that match. Press `Enter` for the next match and `Shift+Enter` for the previous one. Press `Escape` or select **Close find** to show every line again.
- **Save as note** saves the feed's transcript as a note, as **PodNotes: Transcribe current episode** does. It never transcribes the audio. Once the episode's transcript note exists, the button reads **Open note** and opens it. Where the panel is narrow, such as in the sidebar or on a phone, the button shows only its icon: a page with a plus sign for **Save as note**, or a page with lines for **Open note**. See [Transcribe episodes](/transcripts/#read-the-transcript-in-the-player).

This clip opens **Transcript**, selects a line to play from it, and finds the word "walk":

![The full player's Transcript panel: a selected line plays from its time, and a search for walk shows only the lines that contain it](/videos/transcript.mp4)

When there is no transcript yet, the panel offers a button to make one from the audio. It reads **Transcribe with ElevenLabs**, or names whichever service you chose, and a **Paid** tag shows that the service bills you. With your own server, it reads **Transcribe with your server**. PodNotes saves the result as a note and shows its lines here. See [Transcribe episodes](/transcripts/).

### Up next

The panel shows the episodes in the queue and their total time left. Select an episode to play it.

- To reorder, drag an episode by its grip, the six dots on its left. With the keyboard, move the focus to the grip and press `Up` or `Down`.
- To remove an episode, select the cross on the right of its row.
- **Edit** opens the Queue page. See [Use the queue and playlists](/playlists/).

## Use the keyboard

These keys work while the full player is open and the PodNotes view is active, for example after you select something in it:

| Key | What it does |
| --- | --- |
| `Space` | Plays or pauses. On a button, a field, or the progress bar, it does that control's own job. |
| `Escape` | Closes the volume slider, then the transcript search, then the full player. A menu closes first, and a full-screen video leaves full screen first. |

These keys work on the control that has focus:

| Control | Keys |
| --- | --- |
| The progress bar | `Left` and `Right` move 5 seconds, `Page Down` and `Page Up` move 30 seconds, and `Home` and `End` go to the start and the end. `Down` and `Up` work as `Left` and `Right`. |
| A panel tab, in a wide view | `Left` and `Right` move to the previous or next panel, and `Home` and `End` go to the first or last. |
| A grip in **Up next** or on the Queue page | `Up` and `Down` move the episode one place. |

If your system is set to reduce motion, the PodNotes view turns off its animations.

## Use a headset or media keys

Media keys, headset buttons, and your system's media controls work while an episode is loaded, on a computer. On a phone, see [Control playback from a headset or the lock screen](/mobile/#control-playback-from-a-headset-or-the-lock-screen).

| Control | What it does |
| --- | --- |
| Play and pause | Plays or pauses the episode |
| Skip backward and forward | Moves by **Skip back (s)** or **Skip forward (s)** |
| Previous track | Captures a timestamp |
| Next track | Moves forward by **Skip forward (s)** |
| The system's progress bar | Jumps to the point you select |

A triple press on a headset often sends previous track, so by default it saves the moment you are hearing. The timestamp goes [where a capture goes](/timestamps/#choose-where-a-timestamp-goes).

To give the two track buttons another job, open **Settings → PodNotes** and look under **Headset and lock screen**. They can also skip, change chapter, or play the next episode in the queue. With **Next in queue**, the episode you leave goes to the end of the queue, so each press moves on. Which button a press sends depends on your headset, and some send none.

## Where playback starts

- An episode resumes where you stopped. An episode you finished starts from the beginning.
- When Obsidian starts, the mini player shows the episode you played last, paused at its saved position. It plays when you play it.
- When an episode ends, PodNotes marks it played and removes it from the queue and from your own playlists. It stays in **Favorites**. With **Queue episodes I switch away from** on, the first episode in the queue then starts.
- A move to the very end pauses the episode 0.25 seconds before its end.
- When you play an episode that ended, it starts from the beginning. It plays from a later position instead when you moved the position after it ended, or when another device synced a position before the end. See [Sync between devices](/sync/#use-podnotes-on-two-devices).

## Watch video

A video episode plays in the full player. Select the picture to play or pause. To read the episode's description, select **Show description** in **Episode options**.

- For the whole screen, select **Fullscreen** at its bottom right. Press `Escape` or select **Exit fullscreen** to leave. An iPhone uses its own video player.
- In a narrow view, an open panel covers the picture while the sound continues.
- In a popout window, the player shows the artwork instead, and the video keeps playing.

## When an episode cannot play

When an episode's media cannot load, the full player shows "Could not load this episode's media." and a **Retry** button. The playback controls are turned off until the media loads, and **Timestamp** and **Create note** still work. A downloaded or local file that is gone from its path also shows this message. See [Downloads and local files](/local_files/#move-or-rename-your-files).
