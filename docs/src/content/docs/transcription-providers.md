---
title: Choose a transcription provider
slug: transcription-providers
description: Pick a service that turns podcasts into text in Obsidian, connect it with a key, and transcribe your first episode.
---

Some podcasts publish a transcript, and PodNotes [saves those for free](/transcripts/). For the rest, connect a service that turns audio into text. You pay the service directly, and PodNotes charges nothing.

**Not sure? Choose ElevenLabs.** It tells speakers apart, adds clickable times, and fetches public episodes itself, so your device uploads nothing.

| Provider | Speakers | Times | Choose it if |
| --- | --- | --- | --- |
| **ElevenLabs** | Yes | Yes | You want the least setup |
| **Deepgram** | Yes | Yes | You already have a Deepgram key |
| **OpenRouter** | Yes | Yes | You pay for other AI models there |
| **OpenAI** | No | No | You have a key, and plain text is enough |
| **OpenAI-compatible server** | No | Usually | You want the audio to stay on your own computer |

## Set up ElevenLabs, Deepgram, or OpenAI

1. Create an API key on [ElevenLabs](https://elevenlabs.io/app/developers/api-keys), [Deepgram](https://console.deepgram.com/), or [OpenAI](https://platform.openai.com/api-keys), and copy it.
2. In **Settings → PodNotes**, under **Transcripts**, select that service in **Transcription provider**.
3. Select **Link...** in the **API key** row.

   ![Obsidian's Add secret dialog, with elevenlabs-api-key as the ID and the key hidden in the Secret field](/screenshots/add-secret.webp)

4. Give the key a name in **ID**, paste it in **Secret**, and select **Save**. If you have saved secrets before, you pick from a list first.

The section then looks like this. Leave **Model** as it is.

![The provider, API key, and model rows, with ElevenLabs selected, a linked key, and the recommended Scribe v3 model](/screenshots/transcript-settings.webp)

If you restrict what an ElevenLabs key may do, allow Speech to Text.

## Transcribe your first episode

1. Play an episode. You can pause it.
2. Run **PodNotes: Transcribe current episode** from the command palette.

You can keep listening. The transcript opens as a note when it is done.

## Set up OpenRouter

1. Create an API key on the [OpenRouter keys page](https://openrouter.ai/settings/keys).
2. Under **Transcripts**, select **OpenRouter** in **Transcription provider**.
3. Link the key in the **OpenRouter API key** row, as above.

![The provider, API key, and model rows, with OpenRouter selected and Grok STT 2.0 recommended](/screenshots/openrouter-settings.webp)

**Model** starts on **Grok STT 2.0**, which labels speakers. [OpenRouter models](/transcription-reference/#openrouter-models) compares the other four.

## Set up an OpenAI-compatible server

This is for people who run their own transcription server, such as `whisper.cpp`, `faster-whisper`, or `speaches`, or use a hosted one, such as Groq.

1. Start your server, or copy the address of a hosted one.
2. Under **Transcripts**, select **OpenAI-compatible server** in **Transcription provider**.
3. In **Server address**, enter its URL up to and including `/v1`.
4. In **Server model**, enter the model ID your server expects.
5. If the server needs a key, link it. Otherwise leave that row alone.

![The provider, server address, API key, and server model rows, filled in for a server on this computer](/screenshots/openai-compatible-settings.webp)

On a phone, `localhost` means the phone, so enter your computer's network address instead, such as `http://192.168.1.20:8000/v1`.

## Use your key on another device

Your choice of provider syncs with your vault, but the key never does. On each other device where you transcribe, select **Link...** and add the key once.

## Compare models and limits

[Transcription models and limits](/transcription-reference/) lists every model, how long an episode can be, who fetches the audio, and which server addresses PodNotes accepts.
