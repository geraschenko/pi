# Dependency security review — 2026-10-26

## Prepared changes

All changes are unstaged and uncommitted. No Git index/history mutations, publishing, lifecycle scripts, builds, force fixes, or dependency overrides were used.

| Dependency | Change | Reason |
| --- | --- | --- |
| Coding-agent Undici | 8.10.2 → 8.12.2 | Security fixes in the HTTP runtime, including process crashes from malicious response encodings and TLS renegotiation. |
| Vitest, all ten workspace pins | 4.1.11 → 4.1.12 | Updates vulnerable `@vitest/mocker`; GHSA-qxg6-89mg-rqv8 concerns mock registration through the development-server WebSocket. |
| Gondolin example | 0.12.0 → 0.14.0 | Removes vulnerable `node-forge` (GHSA-86w9-cpqp-85rv); also includes upstream filesystem path-validation race and networking fixes. |

Regenerated the root lock, coding-agent installer lock, and Gondolin example lock. The example lock also advances Undici 6.26.0 → 6.29.1; the root already used 6.29.1 for Gondolin. Root-lock incidental changes are Chai 6.2.2 → 6.3.0 and relocation of unchanged fdir 6.5.0 to the root. No new lifecycle-script dependency was introduced.

## Compatibility assessment

- Undici: reviewed 8.12.2 security notes and comparison history. Changes cover TLS callback preservation, redirects/cache isolation, decompression errors, integrity checks, EventSource bounds, and WebSocket backpressure. Pi's HTTP/1.1 and CONNECT-tunnel configuration is unchanged; HTTP regression tests pass. Reviewed 6.29.1 notes for the example lock as well. These tests do not exhaustively exercise each upstream vulnerability.
- Vitest: patch upgrade; all workspace pins remain consistent. No use of the affected browser mock plugins was found during the initial investigation.
- Gondolin: pre-1.0 minor upgrade with behavioral changes. Internal destinations are blocked by default without a custom IP policy; `close()` is terminal rather than permitting restart. Secret placeholders also default to shared-marker mode. Pi's example does not configure secret placeholders or request closed-VM restart, but users relying on access to private-network services should review the network-policy change. A real VM smoke test passed; this is not exhaustive network-policy or sandbox-security validation.

Upstream references:

- https://github.com/nodejs/undici/releases/tag/v8.12.2
- https://github.com/nodejs/undici/releases/tag/v6.29.1
- https://github.com/earendil-works/gondolin/compare/v0.12.0...v0.14.0
- https://github.com/advisories/GHSA-qxg6-89mg-rqv8

## Validation

Environment: Node 26.12.1, npm 11.20.0. Installs used `--ignore-scripts`.

- `npm run check`: passed after both logical upgrade steps; formatter made no changes. Includes TypeScript, dependency checks, entry graphs, installer-lock consistency, and browser smoke.
- Coding-agent targeted tests: 73 passed, 10 skipped across seven selected files: `http-dispatcher`, `management-http`, `rpc-state-fold-consistency`, `rpc-state-fold`, `rpc-image-validation`, `rpc-prompt-response-semantics`, and `agent-session-tree-navigation`.
- Durable `memory-storage.test.ts`: 26 passed.
- Gondolin real VM smoke: startup, exec, mounted-file write/truncation, host readback, guest read/stat/list, and close passed, using an isolated temporary workspace.
- Gondolin standalone example lock audit: zero vulnerabilities.
- `git diff --check`: passed.
- Validation gap: both Cloudflare Worker suites (`storage`, `wake`) and Durable `codemode.test.ts` failed to load `@earendil-works/pi-ai/utils/identity`. The exported `packages/ai/dist/utils/identity.js` is absent. No tests in those suites ran; no baseline comparison was performed. Builds were not run, and unrelated source/configuration was not changed to work around the missing artifact.
- npm reported the existing autoevals package-manager engine warning (it requests pnpm). Repository checks themselves passed without diagnostics.

## Remaining findings and recommendations

Root `npm audit` reports **6 affected packages: 4 high, 2 moderate**, down from the previously inspected 10. These are package-level counts, including parent packages flagged through dependencies, not six independent vulnerabilities. The remaining vulnerable libraries are Miniflare's Undici 7.29.1 and Zod 3.25.76 / 4.6.5. Coding-agent's direct Undici and Gondolin are no longer flagged.

1. **Defer Cloudflare plugin 1.4.4 → 1.4.8 until it satisfies the release-age policy.** Version 1.4.8 was published 2026-10-26 14:29:18 UTC. The repository's `.npmrc` requires a two-day minimum age, so npm rejected it; the pin remains unchanged. Version 1.4.7 still uses Zod 4.6.5. Retry on/after 2026-10-28 14:29:18 UTC, then regenerate the root lock and run Worker tests with the required AI artifacts available. Plugin 1.4.8 brings Zod 4.6.6 and updated Miniflare/Wrangler, addressing this dependency branch. An earlier installation requires an explicit policy exception.
2. **Do not force Zod 4 into Zod 3 consumers.** GHSA-mrhx-c7xc-m3w5 covers memory exhaustion while validating oversized invalid collections. Sandbox runtime 0.0.26 requires Zod 3; even the inspected latest 0.0.81 still requires `^3.25.0` and additionally depends on node-forge. Updating it solely to clear this audit finding would not work. SDKs and eval tooling also resolve Zod 3. Await compatible upstream remediation or separately assess/migrate the consumers; no blanket override is prepared. Reachability of this vulnerability through each consumer was not established by this dependency review.

Recommendation: accept the prepared Undici/Vitest changes; review Gondolin's network-policy change before accepting that upgrade. Retain the two explicit follow-ups above rather than using `npm audit fix --force`.
