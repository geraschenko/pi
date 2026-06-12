# RPC Mode

RPC mode runs Pi as a long-lived subprocess controlled through JSON records on stdin and stdout. Use it for language-independent integrations, process isolation, IDEs, and custom user interfaces.

For an in-process Node.js or Bun integration, prefer the [SDK](sdk.md). For a subprocess-based TypeScript integration, prefer the exported `RpcClient`, which starts Pi, correlates responses, exposes typed command methods, and delivers events to listeners.

| Interface | Process boundary | Control model | Best fit |
|---|---|---|---|
| [SDK](sdk.md) | In process | Direct TypeScript methods and events | Node.js or Bun hosts that want complete API access |
| RPC | Child process | JSONL commands, responses, and events | Other languages, isolated processes, IDEs, or custom clients |

## Start RPC mode

```bash
pi --mode rpc --no-session
```

Normal CLI options still select the working folder, model, tools, resources, and session behavior. Common choices include `--provider`, `--model`, `--name`, `--no-session`, and `--session-dir`. See [Command Line](cli.md) for the complete, version-specific interface; `pi --help` is authoritative for the installed version.

RPC mode rejects `@file` prompt arguments. Send prompts through the [`prompt`](rpc-commands.md#prompt) command instead.

## Interactive RPC Socket Mode

If you need the normal interactive TUI and a machine-readable control channel at the same time, use:

```bash
pi --rpc-socket /tmp/pi.sock [options]
```

This keeps the terminal owned by interactive pi and exposes the RPC protocol over a Unix domain socket instead of stdin/stdout.

Key differences from `--mode rpc`:
- the socket connection receives an initial hello record: `{"type":"hello","protocol":"pi-rpc-socket","version":1}`
- events are broadcast to all connected clients
- responses are sent only to the client that issued the command
- `extension_ui_request` / `extension_ui_response` are not used on the socket
- socket clients receive `ui_wait_start` / `ui_wait_end` summary events when interactive extension UI is waiting on a human
- normal shutdown emits a final `{"type":"shutdown"}` record before the socket closes

The command set and normal session event payloads otherwise match `--mode rpc` as closely as possible.

## Image inputs

`prompt`, `steer`, and `follow_up` accept an optional `images` array of `ImageContent` objects: `{"type":"image","data":"base64-encoded-data","mimeType":"image/png"}`.

Images use the session's shared conversion and resize pipeline when their user message enters the conversation. Queued inputs are processed at delivery, using the then-current session image settings and resize profile, not when the command is accepted. Events and history contain the processed images and any notes.

A supported client-supplied `mimeType` (png, jpeg, gif, webp) is trusted, not sniffed from the bytes. Other MIME types trigger an attempted conversion to PNG. Resizing honors the user's auto-resize setting (on by default); resized images receive a dimension note. Conversion or resize failures drop the image and append an omission note; they do not reject the command. Notes are appended as a text block and are not numbered. With auto-resize disabled, bytes labeled with a supported MIME type pass through without decoding or validation. Clients must supply the correct MIME type and valid image bytes.

## Tree navigation

### navigate_tree

Move the tip of the active branch to another entry in the session tree — the RPC equivalent of the interactive `/tree` command. Unlike `fork`/`clone`, this stays in the same session file and keeps the same session id. Any entry id from `get_entries` or `get_tree` is a valid target.

```json
{"type": "navigate_tree", "targetId": "abc123"}
```

With branch summarization of the abandoned branch:
```json
{"type": "navigate_tree", "targetId": "abc123", "summarize": true, "customInstructions": "Focus on decisions made", "replaceInstructions": false, "label": "before refactor"}
```

All options besides `targetId` are optional:
- `summarize`: Append a branch summary entry of the abandoned branch at the target position
- `customInstructions`: Extra instructions for the summarizer
- `replaceInstructions`: If `true`, `customInstructions` replaces the default summarizer prompt instead of supplementing it
- `label`: Label to attach to the summary entry (or the target entry when not summarizing)

Target semantics: navigating to a user message (or `custom_message`) rewinds to just *before* it — the new leaf is the entry's parent and the message text is returned as `editorText` so it can be edited and re-sent. Navigating to any other entry makes that entry the new leaf. Navigating to the current leaf is a no-op.

Response:
```json
{
  "type": "response",
  "command": "navigate_tree",
  "success": true,
  "data": {"editorText": "The original prompt text...", "cancelled": false}
}
```

`data` may also include `summaryEntry` (the appended branch summary entry, when summarizing) and `aborted: true` (when summarization was aborted; `cancelled` is also `true`). `cancelled: true` without `aborted` means a `session_before_tree` extension handler cancelled the navigation.

Navigation fails with a `success: false` response while a response is streaming or compaction is running. On success, a `tree_navigated` event is emitted to all subscribers.

### tree_navigated

Emitted when the tip of the active branch moves within the session tree — whether triggered by the `navigate_tree` command, the interactive `/tree` command, or an extension. The session id and file are unchanged.

```json
{
  "type": "tree_navigated",
  "oldLeafId": "def456",
  "newLeafId": "abc123",
  "summaryEntry": {"type": "branch_summary", "id": "ghi789", "summary": "...", "...": "..."}
}
```

`oldLeafId` and `newLeafId` are `null` for the root position. `summaryEntry` is present only when the navigation appended a branch summary; its `fromHook` field records whether the summary text came from an extension's `session_before_tree` handler. After this event, clients holding cached messages should refetch (`get_messages` or `get_entries`) — the agent's context has been rebuilt from the new leaf.

## Protocol records

The protocol has four record families:

| Direction | Record | Purpose |
|---|---|---|
| stdin | Command | Ask Pi to prompt, inspect state, change configuration, or manage the session |
| stdout | `response` | Report whether one command succeeded and return any command data |
| stdout | Session event | Stream run, message, tool, queue, compaction, and retry activity |
| Both | Extension UI record | Forward supported extension interactions between Pi and the client |

See [RPC Commands](rpc-commands.md), [JSON Event Stream](json.md), and [RPC Extension UI](rpc-extension-ui.md) for the canonical record definitions.

### Correlate commands and responses

Every command accepts an optional string `id`. A matching response repeats it:

```json
{"id":"req-1","type":"get_state"}
{"id":"req-1","type":"response","command":"get_state","success":true,"data":{"...":"..."}}
```

Use unique IDs whenever more than one command can be outstanding. Command handling is asynchronous, so clients should correlate by ID rather than response order.

Session events generally have no command ID because they describe session activity. `bash_execution_update` is the exception: when the originating [`bash`](rpc-commands.md#bash) command has an ID, its output events repeat that ID.

An `extension_ui_response` uses the ID supplied by its `extension_ui_request`. It does not produce a normal command response.

## Framing

RPC uses strict JSONL framing. Write one complete JSON object per record and terminate it with LF (`\n`). Read stdout as a byte or UTF-8 stream and split records only on LF. Strip an optional preceding carriage return to accept CRLF input.

Do not use a generic line reader that treats Unicode line or paragraph separators as record boundaries. In particular, Node.js `readline` also splits on `U+2028` and `U+2029`, which are valid inside JSON strings.

Read stdout continuously. Pi honors stdout backpressure, but a client that stops reading can stall the process. Honor stdin backpressure when writing commands. Stdout is reserved for protocol records; diagnostics and application logging go to stderr.

## Run lifecycle

A successful `prompt` response means the prompt was accepted, queued, or handled. It does not mean model work completed:

```json
{"id":"req-2","type":"prompt","message":"Review this repository"}
{"id":"req-2","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}
```

`data.disposition` reports what happened to the prompt. If it is `"handled"`, no run started for this prompt, so don't wait for `agent_settled`. See [RPC Commands](rpc-commands.md#prompt) for all values.

Continue consuming [events](json.md) after that response. `agent_end` marks the end of one low-level agent run, but retries, overflow recovery, compaction, steering, or follow-up work can still follow. Wait for `agent_settled` when the client needs to know Pi will not continue automatically.

Subscribe before sending a prompt to avoid missing a fast completion. `RpcClient.promptAndWait()` does this internally. If using separate `RpcClient` calls, install the event listener before `prompt()` and call `waitForIdle()` only while a run is active.

## Errors

A failed command returns one response with `success: false`:

```json
{"id":"req-3","type":"response","command":"set_model","success":false,"error":"Model not found: invalid/model"}
```

Malformed JSON produces a parse response without a request ID:

```json
{"type":"response","command":"parse","success":false,"error":"Failed to parse command: Unexpected token..."}
```

A success response only covers command handling. Provider failures and aborts after a prompt is accepted appear in the message and event stream.

Clients must also handle child-process startup failures, unexpected exits, stderr diagnostics, cancellation, and their own deadlines. Do not parse stderr as protocol data.

## Shutdown

Close the child's stdin to request an orderly shutdown. Pi disposes the active runtime and waits for pending work to finish before exiting, so give it time to exit before killing it. Clients should still handle process signals and unexpected exits.

SIGTERM and SIGHUP also start an orderly shutdown. Once a shutdown has started, from either stdin EOF or a signal, a stdin EOF or a single signal does not interrupt it; a second signal exits at once. Closing stdin and sending SIGTERM together is safe.

An extension can also request shutdown with `ctx.shutdown()`. If the session is idle and no command is being handled, Pi shuts down right away. Otherwise it shuts down once the current command finishes (for `prompt`, once the prompt settles) or the active run emits `agent_settled`. (A request made while an extension-started compaction is running waits for the next command or run to finish.)

## Minimal client

This Python example uses a binary pipe reader, which splits on LF without treating Unicode separators as protocol boundaries:

```python
import json
import subprocess

process = subprocess.Popen(
    ["pi", "--mode", "rpc", "--no-session"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
)

assert process.stdin is not None
assert process.stdout is not None

command = {"id": "prompt-1", "type": "prompt", "message": "Hello"}
process.stdin.write(json.dumps(command).encode("utf-8") + b"\n")
process.stdin.flush()

while line := process.stdout.readline():
    record = json.loads(line)
    if record.get("type") == "message_update":
        update = record["assistantMessageEvent"]
        if update["type"] == "text_delta":
            print(update["delta"], end="", flush=True)
    elif record.get("type") == "agent_settled":
        print()
        break

process.stdin.close()
process.wait()
```

For maintained TypeScript clients, use the checked [RPC client example](../examples/rpc-client.ts). It requires a built Pi CLI because the repository example points to `dist/cli.js`.

## Reference

- [RPC Commands](rpc-commands.md): every stdin command and response
- [JSON Event Stream](json.md): shared stdout session events and streaming reconstruction
- [RPC Extension UI](rpc-extension-ui.md): dialogs, notifications, responses, and limitations
- [Message Types](message-types.md): messages and content blocks used by responses and events
- [Session File Format](session-format.md): entries returned by session commands
- [`rpc-types.ts`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/modes/rpc/rpc-types.ts): exported TypeScript protocol definitions
- [`RpcClient`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/modes/rpc/rpc-client.ts): subprocess client implementation

## Moved reference anchors

The detailed references formerly on this page now have dedicated pages. These anchors preserve existing links.

<a id="prompt"></a>
<a id="steer"></a>
<a id="follow_up"></a>
<a id="abort"></a>
<a id="clear_queue"></a>
<a id="new_session"></a>
<a id="get_state"></a>
<a id="get_messages"></a>
<a id="set_model"></a>
<a id="cycle_model"></a>
<a id="get_available_models"></a>
<a id="set_thinking_level"></a>
<a id="cycle_thinking_level"></a>
<a id="get_available_thinking_levels"></a>
<a id="set_steering_mode"></a>
<a id="set_follow_up_mode"></a>
<a id="compact"></a>
<a id="set_auto_compaction"></a>
<a id="set_auto_retry"></a>
<a id="abort_retry"></a>
<a id="bash"></a>
<a id="abort_bash"></a>
<a id="get_session_stats"></a>
<a id="export_html"></a>
<a id="switch_session"></a>
<a id="fork"></a>
<a id="clone"></a>
<a id="get_fork_messages"></a>
<a id="get_entries"></a>
<a id="get_tree"></a>
<a id="get_last_assistant_text"></a>
<a id="set_session_name"></a>
<a id="get_commands"></a>

Command details moved to [RPC Commands](rpc-commands.md).

<a id="message_update-streaming"></a>
<a id="bash_execution_update"></a>
<a id="compaction_start--compaction_end"></a>
<a id="summarization_retry_scheduled--summarization_retry_attempt_start--summarization_retry_finished"></a>

Event details moved to [JSON Event Stream](json.md).

<a id="extension-ui-protocol"></a>

Extension interaction details moved to [RPC Extension UI](rpc-extension-ui.md).
