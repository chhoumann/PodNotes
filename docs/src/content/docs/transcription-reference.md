---
title: Transcription models and limits
slug: transcription-reference
description: Every transcription model PodNotes offers, how long an episode can be, who fetches the audio, and the rules for server addresses and keys.
---

Look up what each transcription model can do. To set one up, see [Choose a transcription provider](/transcription-providers/).

## Models

| Provider | Model | Times | Speakers | Prices |
| --- | --- | --- | --- | --- |
| **ElevenLabs** | **Scribe v3** | Yes | Yes | [ElevenLabs](https://elevenlabs.io/pricing/api) |
| **Deepgram** | **Nova-3** | Yes | Yes | [Deepgram](https://deepgram.com/pricing) |
| **OpenRouter** | Five, [listed below](/transcription-reference/#openrouter-models) | Yes | Three of five | [OpenRouter](https://openrouter.ai/models?output_modalities=transcription) |
| **OpenAI** | **GPT Transcribe** | No | No | [OpenAI](https://openai.com/api/pricing/) |
| **OpenAI-compatible server** | Any it offers | If the server returns them | No | Your server's |

## OpenRouter models

| Model | Speaker labels | Long episodes |
| --- | --- | --- |
| **Grok STT 2.0** (recommended) | Yes, and it matches voices across the parts of an MP3 | Split past 30 minutes or 18 MB |
| **ElevenLabs Scribe v3** | Yes, numbered again in each part | One request for a public episode the feed lists at 30 minutes or less, otherwise split past 30 minutes or 18 MB |
| **MAI-Transcribe 2.5** | Yes, numbered again in each part | Split past 30 minutes or 18 MB |
| **Voxtral Mini Transcribe 3** | No | Split past 15 minutes or 12 MB |
| **Qwen3 ASR 1.7B** | No | Split past 15 minutes or 12 MB |

## Long episodes

PodNotes splits an episode that is too long for one request, and joins the parts.

| Provider | Longest in one request |
| --- | --- |
| **ElevenLabs** | 15 hours or 5 GB |
| **Deepgram** | 2 GB |
| **OpenRouter** | 15 or 30 minutes, depending on the model |
| **OpenAI** | 34.5 minutes or 24 MB |
| **OpenAI-compatible server** | 24 MB |

## Who fetches the audio

**ElevenLabs**, **Deepgram**, and OpenRouter's **ElevenLabs Scribe v3** fetch a public episode themselves, so your device uploads nothing. That works for a show you added by its public feed, while the feed still lists the episode at a public address.

With every other model, your device downloads or reads the audio and uploads it. It also does that for [private feeds](/private-feeds/), [local files](/local_files/), episodes too long for one request, and addresses the provider cannot reach.

## When a model changes

PodNotes checks OpenRouter's public model list about once a day, without sending your key:

- A model with an end date shows it, such as `, ends 2027-06-01`.
- A model OpenRouter no longer offers shows `, no longer offered`. PodNotes then uses the first model OpenRouter still offers, normally **Grok STT 2.0**, and tells you in a notice.
- A model that PodNotes itself replaced shows its ID, such as `elevenlabs/scribe-v2`. See [Replaced OpenRouter models](/upgrade/#replaced-openrouter-models).

If your [OpenRouter privacy settings](https://openrouter.ai/settings/privacy) block every route to a model, transcription stops, and the notice asks you to change them or pick another model.

## Server addresses PodNotes accepts

**Server address** takes an `http://` or `https://` URL with an optional port, without a user name, password, or `#` fragment. The key has its own row. PodNotes adds `/audio/transcriptions` to the end unless the address already has it.

PodNotes asks for word and segment times first. If the server refuses that request with HTTP 400, PodNotes asks again for plain text.

## API keys across devices and backups

Obsidian keeps your keys in secret storage on each device. Sync copies your choice of provider and model, and a reference to the key, but never the key.

- On another device, the key row says "The selected secret is not available on this device. Select an existing secret or create one." Add the key there once.
- PodNotes keeps the keys of providers you switch away from, so you can switch back.
- **Export settings** leaves keys out unless you turn on **Include API keys**. That file then holds them as plain text, so treat it like a password. See [API keys in a settings file](/import_export/#api-keys-in-a-settings-file).
- Versions before 2.19.0 kept keys as plain text in `data.json`. PodNotes moves them when it updates, but old backups still hold them. Replace a key on the provider's site if one may have leaked.
