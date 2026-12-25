import { isPlainObject } from "src/persistence/codecUtils";
import type { ModelProfile, Provider } from "./types";

function requestForm(model: ModelProfile, file: File): FormData {
	const form = new FormData();
	form.append("model", model.id);
	form.append("file", file);
	form.append("response_format", "json");
	return form;
}

/**
 * https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
 *
 * gpt-transcribe answers with text only, so an OpenAI transcript has no timestamps and no
 * speaker labels. OpenAI shuts down its other transcription models on 2027-02-26.
 */
export const openai: Provider = {
	models: [
		{
			id: "gpt-transcribe",
			label: "GPT Transcribe",
			speakers: false,
			url: false,
			// OpenAI documents 25 MB, and counts the whole request:
			// https://developers.openai.com/api/docs/guides/speech-to-text
			maxUploadBytes: 25_000_000,
			// OpenAI states no length limit, so this is the longest request measured to work.
			maxSeconds: 2070,
		},
	],
	form: requestForm,

	async transcribe({ apiKey, model, audio }, send) {
		if ("url" in audio) throw new Error("OpenAI takes no audio address.");
		const answer = await send({
			url: "https://api.openai.com/v1/audio/transcriptions",
			headers: { Authorization: `Bearer ${apiKey}` },
			body: requestForm(model, audio.file),
		});
		return {
			text: isPlainObject(answer) && typeof answer.text === "string" ? answer.text : "",
		};
	},

	// A used-up quota answers 429 like a rate limit, but waiting does not cure it.
	failure: (status, body) =>
		status === 429 &&
		isPlainObject(body) &&
		isPlainObject(body.error) &&
		body.error.code === "insufficient_quota"
			? "credits"
			: undefined,
};
