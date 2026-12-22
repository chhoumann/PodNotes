---
title: Choose a transcription provider
slug: transcription-providers
description: Pick a service to transcribe podcasts in Obsidian, set up its key, and compare models, timestamps, speaker labels, and limits.
---

Some podcasts publish a transcript, and PodNotes [saves those for free](/transcripts/). For the rest, connect a service that turns audio into text. You pay that service directly. PodNotes charges nothing.

| If you want | Choose |
| --- | --- |
| Speaker labels and timestamps with the least setup | **ElevenLabs**, the default |
| To use a Deepgram key you already have | **Deepgram** |
| One key and balance for many AI models | **OpenRouter** |
| Plain text on an OpenAI key you already have | **OpenAI** |
| To keep the audio on your own computer | **OpenAI-compatible server** |

## Set up ElevenLabs, Deepgram, or OpenAI

1. Create an API key on [ElevenLabs](https://elevenlabs.io/app/developers/api-keys), [Deepgram](https://console.deepgram.com/), or [OpenAI](https://platform.openai.com/api-keys).
2. In **Settings → PodNotes**, under **Transcripts**, select that service in **Transcription provider**.
3. In the **API key** row, select **Link...**, or **Change** if a key is already set.
4. In the secret picker, create a secret that holds your key.

Leave **Model** on the recommended one: **Scribe v3** on ElevenLabs, **Nova-3** on Deepgram, or **GPT Transcribe** on OpenAI. If you restrict what an ElevenLabs key may do, allow Speech to Text.

![The Transcripts group in PodNotes settings with ElevenLabs selected](/screenshots/transcript-settings.webp)

Now play an episode and run **PodNotes: Transcribe current episode**.

## Set up OpenRouter

1. Create an API key on the [OpenRouter keys page](https://openrouter.ai/settings/keys).
2. In **Settings → PodNotes**, under **Transcripts**, select **OpenRouter** in **Transcription provider**.
3. In the **OpenRouter API key** row, select **Link...**, or **Change** if a key is already set, and create a secret that holds your key.
4. In **Model**, keep **Recommended (Grok STT 2.0)**, or pick another.

![Transcripts settings with OpenRouter selected and the Model dropdown open on its five models](/screenshots/openrouter-models.webp)

**Grok STT 2.0**, **ElevenLabs Scribe v3**, and **MAI-Transcribe 2.5** label speakers. **Voxtral Mini Transcribe 3** and **Qwen3 ASR 1.7B** do not. All five add timestamps.

## Set up an OpenAI-compatible server

Any server with a `/v1/audio/transcriptions` endpoint works: `whisper.cpp`, `faster-whisper`, or `speaches` on your own computer, or a hosted one such as Groq.

1. Start your server, or copy the address of a hosted one.
2. In **Settings → PodNotes**, under **Transcripts**, select **OpenAI-compatible server** in **Transcription provider**.
3. In **Server address**, enter its URL up to and including `/v1`, such as `http://localhost:8000/v1`.
4. In **Server model**, enter the model ID your server expects, such as `whisper-large-v3-turbo` on Groq.
5. If the server needs a key, link it in **OpenAI-compatible server API key**. Otherwise leave that row alone.

![The Transcripts group in PodNotes settings with OpenAI-compatible server selected](/screenshots/openai-compatible-settings.webp)

With a server on the same computer, the audio never leaves it. On a phone, `localhost` means the phone, so enter your computer's network address instead, such as `http://192.168.1.20:8000/v1`.

You get timestamps when the server returns word or segment times, and plain text when it does not. These servers do not label speakers.

## Provider and model reference

| Provider and models | Timestamps | Speaker labels | Who fetches a public episode | Longest request |
| --- | --- | --- | --- | --- |
| **ElevenLabs**<br>**Scribe v3** ([pricing](https://elevenlabs.io/pricing/api)) | Yes | Yes | ElevenLabs | 15 hours or 5 GB |
| **Deepgram**<br>**Nova-3** ([pricing](https://deepgram.com/pricing)) | Yes | Yes | Deepgram | 2 GB |
| **OpenRouter**<br>Five models, [listed below](/transcription-providers/#openrouter-models) ([rates](https://openrouter.ai/models?output_modalities=transcription)) | Yes | Three of five | Your device, except with **ElevenLabs Scribe v3** | 15 or 30 minutes, then split |
| **OpenAI**<br>**GPT Transcribe** ([pricing](https://openai.com/api/pricing/)) | No | No | Your device | 34.5 minutes or 24 MB, then split |
| **OpenAI-compatible server**<br>Any model it offers | If the server returns them | No | Your device | 24 MB, then split |

When a provider fetches the episode itself, your device uploads nothing. That works for a show you added by its public feed, while the feed still lists the episode at a public address. For [private feeds](/private-feeds/), [local files](/local_files/), episodes longer than one request allows, and addresses the provider cannot reach, your device downloads or reads the audio and uploads it.

### OpenRouter models

| Model | Speaker labels | Long episodes |
| --- | --- | --- |
| **Grok STT 2.0** (recommended) | Yes, and it matches voices across the parts of an MP3 | Split past 30 minutes or 18 MB |
| **ElevenLabs Scribe v3** | Yes, numbered again in each part | One request for a public episode the feed lists at 30 minutes or less, otherwise split past 30 minutes or 18 MB |
| **MAI-Transcribe 2.5** | Yes, numbered again in each part | Split past 30 minutes or 18 MB |
| **Voxtral Mini Transcribe 3** | No | Split past 15 minutes or 12 MB |
| **Qwen3 ASR 1.7B** | No | Split past 15 minutes or 12 MB |

PodNotes checks OpenRouter's public model list about once a day, without sending your key:

- A model with an end date shows it, such as `, ends 2027-06-01`.
- A model OpenRouter no longer offers shows `, no longer offered`. PodNotes then uses the first model OpenRouter still offers, normally **Grok STT 2.0**, and tells you in a notice.
- A model that PodNotes itself replaced shows its ID, such as `elevenlabs/scribe-v2`. See [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models).

If your [OpenRouter privacy settings](https://openrouter.ai/settings/privacy) block every route to a model, transcription stops, and the notice asks you to change them or pick another model.

### Server addresses PodNotes accepts

**Server address** takes an `http://` or `https://` URL with an optional port, without a user name, password, or `#` fragment. The key has its own row. PodNotes adds `/audio/transcriptions` to the end unless the address already has it.

PodNotes asks for word and segment times first. If the server refuses that request with HTTP 400, PodNotes asks again for plain text.

### API keys across devices and backups

Obsidian keeps your keys in secret storage on each device. Sync copies your choice of provider and model, and a reference to the key, but never the key.

- On another device, the key row says "The selected secret is not available on this device. Select an existing secret or create one." Add the key there once.
- PodNotes keeps the keys of providers you switch away from, so you can switch back.
- **Export settings** leaves keys out unless you turn on **Include API keys**. That file then holds them as plain text, so treat it like a password. See [API keys in a settings file](/import_export/#api-keys-in-a-settings-file).
- Versions before 2.19.0 kept keys as plain text in `data.json`. PodNotes moves them when it updates, but old backups still hold them. Replace a key on the provider's site if one may have leaked.
