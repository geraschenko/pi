# User image preprocessing

RPC `prompt`, `steer`, and `follow_up` pass image inputs directly to `AgentSession`, just like SDK/extension user messages. There is no RPC-specific conversion or resize pass. Both stdio and socket RPC use this path.

## Timing and ownership

`AgentSession` normalizes user-message images in its awaited agent `message_start` listener, before forwarding the event to extensions or session subscribers. The loop retains the message object, so emitted events, persisted history, and provider context receive the same processed content.

- New prompts reach this point after input and `before_agent_start` hooks.
- Queued prompts, steering messages, and follow-ups reach it when delivered, not when enqueued. Input handlers and prompt expansion are not rerun.
- Processing uses the session's current auto-resize setting and `_limitsModel()` resize profile at admission. A model switch while an image is queued therefore affects its processing. Virtual-model routing for the upcoming request happens later; this does not promise that request's eventual physical-model limits.
- Each image is processed once when its user message enters the conversation. Existing history is not repeatedly resized, and cleared or intercepted inputs are not processed.
- Queue bookkeeping uses the original text, including empty text for image-only messages, before processing can append notes.

## Processing behavior

The shared `processImage` helper converts unsupported formats and optionally resizes images. Successful images retain their position among text blocks. Conversion and dimension hints, or omission notes for failed images, are appended as a text block. Notes use the helper's standard `[Image ...]` wording without RPC-specific image numbering. Processing failures reported by the helper omit the image rather than reject the command.

Supported MIME types (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, including the `image/jpg` alias) are trusted after normalization, not corrected by sniffing the bytes. Other MIME types trigger attempted conversion to PNG.

With auto-resize enabled, undecodable images and images that cannot be reduced below the inline size limit produce an omission note. Resized images receive a dimension hint for coordinate mapping.

With auto-resize disabled, bytes labeled with a supported MIME type pass through without decoding or validation. Conversion is still attempted for other MIME types. Clients remain responsible for valid bytes and correct MIME types; preprocessing does not guarantee provider acceptance.

This admission step covers user messages, not arbitrary images injected later by context hooks or custom-message extensions. Tool-result images have their own shared normalization path.

## Tests and upstream scope

- `test/suite/agent-session-user-images.test.ts`: transport-independent admission tests, queued delivery, model/settings changes, event/history/provider consistency, once-only processing, and cleared/intercepted inputs.
- `test/suite/agent-session-prompt.test.ts`: model selection by `before_agent_start`.
- `test/rpc-image-validation.test.ts`: all three RPC commands with real image conversion/resizing, omission notes, model limits, MIME handling, and auto-resize disabled.

The session change and its session-level tests are independent of `rpc-socket` and can be upstreamed separately. The RPC handler cleanup removes the fork's redundant preprocessing.
