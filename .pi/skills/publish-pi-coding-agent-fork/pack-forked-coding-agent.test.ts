import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("packs without shrinkwrap, rewriting only staged package identity and access", () => {
	const root = mkdtempSync(join(tmpdir(), "pi-fork-pack-test-"));
	try {
		const skillDir = join(root, ".pi/skills/publish-pi-coding-agent-fork");
		const packageDir = join(root, "packages/coding-agent");
		mkdirSync(skillDir, { recursive: true });
		mkdirSync(packageDir, { recursive: true });
		const script = join(skillDir, "pack-forked-coding-agent.ts");
		copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "pack-forked-coding-agent.ts"), script);
		writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, type: "module", workspaces: ["packages/*"] }));
		const packageJson = {
			name: "@earendil-works/pi-coding-agent",
			version: "1.3.0",
			type: "module",
			dependencies: { "@earendil-works/pi-ai": "1.3.0" },
			publishConfig: { registry: "https://registry.npmjs.org/" },
		};
		const original = JSON.stringify(packageJson);
		writeFileSync(join(packageDir, "package.json"), original);
		writeFileSync(join(packageDir, "README.md"), "Fork fixture\n");
		for (const revision of [undefined, "2"]) {
			const env: NodeJS.ProcessEnv = { ...process.env, npm_config_ignore_scripts: "true" };
			delete env.FORK_VERSION;
			if (revision !== undefined) env.FORK_VERSION = revision;
			const output = execFileSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" });
			const metadata = JSON.parse(output) as { tarball: string; packageName: string; forkVersion: string; forkTag: string };
			const version = `1.3.0-fork.${revision ?? "0"}`;
			assert.equal(metadata.packageName, "@geraschenko/pi-coding-agent");
			assert.equal(metadata.forkVersion, version);
			assert.equal(metadata.forkTag, `v${version}`);
			const packed = JSON.parse(execFileSync("tar", ["-xOf", metadata.tarball, "package/package.json"], { encoding: "utf8" }));
			assert.deepEqual(packed, {
				...packageJson,
				name: "@geraschenko/pi-coding-agent",
				version,
				publishConfig: { ...packageJson.publishConfig, access: "public" },
			});
			const files = execFileSync("tar", ["-tzf", metadata.tarball], { encoding: "utf8" });
			assert.ok(!files.includes("npm-shrinkwrap.json"));
			assert.equal(execFileSync("tar", ["-xOf", metadata.tarball, "package/README.md"], { encoding: "utf8" }), "Fork fixture\n");
			assert.equal(readFileSync(join(packageDir, "package.json"), "utf8"), original);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
