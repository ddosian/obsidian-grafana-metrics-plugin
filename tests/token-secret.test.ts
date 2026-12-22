import assert from "node:assert/strict";
import test from "node:test";
import { LEGACY_SECRET_TOKEN_ID, recoverTokenSecretId } from "../src/lib/token-secret";

test("keeps a legacy token under the legacy secret ID", () => {
	assert.equal(recoverTokenSecretId([LEGACY_SECRET_TOKEN_ID], "token-value"), LEGACY_SECRET_TOKEN_ID);
});

test("recovers a secret ID that was stored as the token value", () => {
	assert.equal(
		recoverTokenSecretId([LEGACY_SECRET_TOKEN_ID, "obsidian-grafana-secret"], "obsidian-grafana-secret"),
		"obsidian-grafana-secret",
	);
});

test("uses the only available Grafana secret", () => {
	assert.equal(recoverTokenSecretId(["obsidian-grafana-secret"], null), "obsidian-grafana-secret");
});

test("does not guess when several Grafana secrets exist", () => {
	assert.equal(recoverTokenSecretId(["grafana-a", "grafana-b"], null), "");
});
