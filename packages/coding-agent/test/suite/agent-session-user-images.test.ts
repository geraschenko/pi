import { fauxAssistantMessage, type ImageContent, type UserMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcessImageOptions, ProcessImageResult } from "../../src/utils/image-process.ts";
import { createHarness, type Harness } from "./harness.ts";

const processImage = vi.hoisted(() =>
	vi.fn<(bytes: Uint8Array, mimeType: string, options?: ProcessImageOptions) => Promise<ProcessImageResult>>(),
);
vi.mock("../../src/utils/image-process.ts", () => ({ processImage }));

const originalImage: ImageContent = { type: "image", data: "b3JpZ2luYWw=", mimeType: "image/png" };
const normalizedImage: ImageContent = { type: "image", data: "bm9ybWFsaXplZA==", mimeType: "image/jpeg" };
const omissionNote = "[Image omitted: could not be resized below the inline image size limit.]";

describe("user image admission", () => {
	const harnesses: Harness[] = [];

	beforeEach(() => {
		processImage.mockReset();
		processImage.mockResolvedValue({ ok: true, ...normalizedImage, hints: [] });
	});

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it.each(["prompt-steer", "prompt-followUp", "steer", "followUp", "sendUserMessage"] as const)(
		"normalizes %s at delivery using the current model and setting",
		async (route) => {
			const extensionMessages: UserMessage[] = [];
			const harness = await createHarness({
				models: [{ id: "wide" }, { id: "strict" }],
				settings: { images: { autoResize: false } },
				extensionFactories: [
					(pi) => {
						pi.on("message_start", (event) => {
							if (event.message.role === "user") extensionMessages.push(structuredClone(event.message));
						});
					},
				],
			});
			harnesses.push(harness);
			const strict = harness.getModel("strict")!;
			const resizeOptions = { maxWidth: 1000, maxHeight: 800, maxBytes: 500000 };
			strict.inputLimits = { images: { resize: resizeOptions } };
			const publicMessages: UserMessage[] = [];
			harness.session.subscribe((event) => {
				if (event.type === "message_start" && event.message.role === "user") {
					publicMessages.push(structuredClone(event.message));
				}
			});
			const started = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			let providerMessage: UserMessage | undefined;
			harness.setResponses([
				async () => {
					started.resolve();
					await release.promise;
					return fauxAssistantMessage("first response");
				},
				(context) => {
					providerMessage = structuredClone(context.messages.findLast((message) => message.role === "user"));
					return fauxAssistantMessage("image response");
				},
			]);
			const running = harness.session.prompt("start");
			await started.promise;
			try {
				if (route === "prompt-steer" || route === "prompt-followUp") {
					await harness.session.prompt("inspect", {
						images: [originalImage],
						streamingBehavior: route === "prompt-steer" ? "steer" : "followUp",
					});
				} else if (route === "sendUserMessage") {
					await harness.session.sendUserMessage([{ type: "text", text: "inspect" }, originalImage], {
						deliverAs: "followUp",
					});
				} else {
					await harness.session[route]("inspect", [originalImage]);
				}
				expect(processImage).not.toHaveBeenCalled();
				expect(harness.session.pendingMessageCount).toBe(1);
				await harness.session.setModel(strict);
				harness.settingsManager.setImageAutoResize(true);
			} finally {
				release.resolve();
				await running;
			}

			expect(processImage).toHaveBeenCalledExactlyOnceWith(Buffer.from(originalImage.data, "base64"), "image/png", {
				autoResizeImages: true,
				resizeOptions,
			});
			const expectedContent = [{ type: "text", text: "inspect" }, normalizedImage];
			expect(providerMessage?.content).toEqual(expectedContent);
			expect(extensionMessages.at(-1)?.content).toEqual(expectedContent);
			expect(publicMessages.at(-1)?.content).toEqual(expectedContent);
			const saved = harness.sessionManager
				.getEntries()
				.findLast((entry) => entry.type === "message" && entry.message.role === "user");
			expect(saved?.type === "message" && saved.message.role === "user" && saved.message.content).toEqual(
				expectedContent,
			);
			expect(harness.session.pendingMessageCount).toBe(0);
		},
	);

	it("processes an idle prompt once and does not reprocess its history", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("inspect", { images: [originalImage] });
		await harness.session.prompt("another turn");
		expect(processImage).toHaveBeenCalledTimes(1);
	});

	it.each(["steer", "followUp"] as const)(
		"normalizes %s when continue drains it after an assistant message",
		async (route) => {
			const harness = await createHarness();
			harnesses.push(harness);
			harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
			await harness.session.prompt("start");
			await harness.session[route]("inspect", [originalImage]);
			expect(processImage).not.toHaveBeenCalled();
			await harness.session.agent.continue();
			expect(processImage).toHaveBeenCalledTimes(1);
			expect(harness.session.messages.findLast((message) => message.role === "user")?.content).toContainEqual(
				normalizedImage,
			);
		},
	);

	it.each(["inspect", ""])("omits failed queued images and clears queue text %j", async (text) => {
		processImage.mockResolvedValue({ ok: false, message: omissionNote });
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("start");
		await harness.session.followUp(text, [originalImage]);
		await harness.session.agent.continue();
		const message = harness.session.messages.findLast((message) => message.role === "user");
		expect(message?.content).toEqual([
			{ type: "text", text },
			{ type: "text", text: omissionNote },
		]);
		expect(harness.session.pendingMessageCount).toBe(0);
	});

	it("normalizes images supplied by an input handler without dispatching input twice", async () => {
		let inputCalls = 0;
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", (event) => {
						inputCalls++;
						return { action: "transform", text: event.text, images: [originalImage] };
					});
				},
			],
		});
		harnesses.push(harness);
		await harness.session.followUp("inspect");
		expect(processImage).not.toHaveBeenCalled();
		harness.setResponses([fauxAssistantMessage("initial"), fauxAssistantMessage("done")]);
		await harness.session.agent.prompt("start");
		expect(inputCalls).toBe(1);
		expect(processImage).toHaveBeenCalledTimes(1);
		expect(harness.session.messages.findLast((message) => message.role === "user")?.content).toContainEqual(
			normalizedImage,
		);
	});

	it("does not process images consumed by an input handler", async () => {
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", () => ({ action: "handled" }));
				},
			],
		});
		harnesses.push(harness);
		await harness.session.prompt("handled", { images: [originalImage] });
		await harness.session.steer("handled", [originalImage]);
		expect(processImage).not.toHaveBeenCalled();
		expect(harness.session.pendingMessageCount).toBe(0);
	});

	it("does not process cleared queued images", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		await harness.session.steer("discard", [originalImage]);
		harness.session.clearQueue();
		harness.setResponses([fauxAssistantMessage("done")]);
		await harness.session.prompt("start");
		expect(processImage).not.toHaveBeenCalled();
	});
});
