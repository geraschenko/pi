import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { executeRpcCommand } from "../src/modes/rpc/rpc-command-handler.ts";
import type { RpcResponse } from "../src/modes/rpc/rpc-types.ts";
import * as imageProcessing from "../src/utils/image-process.ts";
import { createHarness, getMessageText, type Harness } from "./suite/harness.ts";

const TINY_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGUExURf8AAP///0EdNBEAAAABYktHRAH/Ai3eAAAAB3RJTUUH6gEOADM5Ddoh/wAAAAxJREFUCNdjYGBgAAAABAABJzQnCgAAACV0RVh0ZGF0ZTpjcmVhdGUAMjAyNi0wMS0xNFQwMDo1MTo1NyswMDowMOnKzHgAAAAldEVYdGRhdGU6bW9kaWZ5ADIwMjYtMDEtMTRUMDA6NTE6NTcrMDA6MDCYl3TEAAAAKHRFWHRkYXRlOnRpbWVzdGFtcAAyMDI2LTAxLTE0VDAwOjUxOjU3KzAwOjAwz4JVGwAAAABJRU5ErkJggg==";
const invalidImage: ImageContent = { type: "image", data: "bm90IGFuIGltYWdl", mimeType: "image/png" };
const validImage: ImageContent = { type: "image", data: TINY_PNG, mimeType: "image/png" };
const omissionNote = "[Image omitted: could not be resized below the inline image size limit.]";

async function submitImages(
	harness: Harness,
	type: "prompt" | "steer" | "follow_up",
	message: string,
	images?: ImageContent[],
): Promise<UserMessage> {
	const responses: RpcResponse[] = [];
	const settled = Promise.withResolvers<void>();
	const unsubscribe = harness.session.subscribe((event) => {
		if (event.type === "agent_settled") settled.resolve();
	});
	try {
		if (type !== "prompt") {
			harness.setResponses([fauxAssistantMessage("initial")]);
			await harness.session.prompt("start");
		}
		harness.setResponses([fauxAssistantMessage("done")]);
		const response = await executeRpcCommand({
			runtimeHost: { session: harness.session } as AgentSessionRuntime,
			command: { id: "image", type, message, images },
			output: (response) => responses.push(response),
		});
		if (response) responses.push(response);
		if (type === "prompt") {
			await settled.promise;
		} else {
			expect(imageProcessing.processImage).not.toHaveBeenCalled();
			await harness.session.agent.continue();
		}
		expect(responses).toEqual([
			{
				id: "image",
				type: "response",
				command: type,
				success: true,
				data: { disposition: type === "prompt" ? "started" : "queued" },
			},
		]);
		expect(imageProcessing.processImage).toHaveBeenCalledTimes(images?.length ?? 0);
		const delivered = harness.session.messages.findLast((message) => message.role === "user");
		if (!delivered) throw new Error("No user message delivered");
		return delivered;
	} finally {
		unsubscribe();
	}
}

describe.each(["prompt", "steer", "follow_up"] as const)("RPC %s image inputs", (type) => {
	let harness: Harness;

	beforeEach(async () => {
		vi.spyOn(imageProcessing, "processImage");
		harness = await createHarness();
	});

	afterEach(() => {
		harness.cleanup();
		vi.restoreAllMocks();
	});

	it("preserves supported MIME types supplied by the client", async () => {
		const image = { ...validImage, mimeType: "image/jpeg" };
		const result = await submitImages(harness, type, "inspect", [image]);
		expect(result.content).toEqual([{ type: "text", text: "inspect" }, image]);
	});

	it.each([undefined, []])("preserves text without images (%j)", async (images) => {
		const result = await submitImages(harness, type, "hello", images);
		expect(result.content).toEqual([{ type: "text", text: "hello" }]);
	});

	it("omits undecodable images and keeps an omission note", async () => {
		const result = await submitImages(harness, type, "inspect", [invalidImage]);
		expect(result.content).toEqual([
			{ type: "text", text: "inspect" },
			{ type: "text", text: omissionNote },
		]);
	});

	it("omits a PNG whose signature is valid but whose body is corrupt", async () => {
		const bytes = Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
			Buffer.from("IHDR"),
			Buffer.alloc(64, 0xff),
		]);
		const result = await submitImages(harness, type, "inspect", [{ ...validImage, data: bytes.toString("base64") }]);
		expect(getMessageText(result)).toContain(omissionNote);
		expect(result.content).not.toContainEqual(expect.objectContaining({ type: "image" }));
	});

	it("handles an image-only message", async () => {
		const result = await submitImages(harness, type, "", [invalidImage]);
		expect(getMessageText(result).trim()).toBe(omissionNote);
		expect(harness.session.pendingMessageCount).toBe(0);
	});

	it("uses the model resize profile and includes a dimension note", async () => {
		harness.getModel().inputLimits = { images: { resize: { maxWidth: 1, maxHeight: 1 } } };
		const result = await submitImages(harness, type, "inspect", [validImage]);
		expect(getMessageText(result)).toContain("[Image: original 2x2, displayed at 1x1.");
		expect(result.content).toContainEqual(expect.objectContaining({ type: "image" }));
	});

	it("keeps good images alongside omission notes for failures", async () => {
		const result = await submitImages(harness, type, "inspect", [validImage, invalidImage]);
		expect(result.content).toEqual([
			{ type: "text", text: "inspect" },
			validImage,
			{ type: "text", text: omissionNote },
		]);
	});

	it("preserves original image bytes when auto-resize is disabled", async () => {
		harness.settingsManager.setImageAutoResize(false);
		harness.getModel().inputLimits = { images: { resize: { maxWidth: 1, maxHeight: 1 } } };
		const result = await submitImages(harness, type, "inspect", [validImage]);
		expect(result.content).toEqual([{ type: "text", text: "inspect" }, validImage]);
	});

	it("trusts bytes with a supported MIME type when auto-resize is disabled", async () => {
		harness.settingsManager.setImageAutoResize(false);
		const result = await submitImages(harness, type, "inspect", [invalidImage]);
		expect(result.content).toEqual([{ type: "text", text: "inspect" }, invalidImage]);
	});
});
