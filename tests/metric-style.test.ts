import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMetricStyle } from "../src/lib/metric-style";

test("sorts thresholds and validates colours", () => {
	const style = normalizeMetricStyle({
		icon: " CPU ",
		color: "#AABBCC",
		thresholds: [
			{ at: 90, color: "#f38ba8" },
			{ at: 70, color: "#f9e2af" },
			{ at: 80, color: "not-a-colour" },
		],
	});
	assert.equal(style.icon, "cpu");
	assert.equal(style.color, "#aabbcc");
	assert.deepEqual(style.thresholds, [
		{ at: 70, color: "#f9e2af" },
		{ at: 90, color: "#f38ba8" },
	]);
});

test("converts legacy warning and critical settings", () => {
	const style = normalizeMetricStyle({
		warnAt: 70,
		warnColor: "#f9e2af",
		critAt: 90,
		critColor: "#f38ba8",
	} as never);
	assert.deepEqual(style.thresholds, [
		{ at: 70, color: "#f9e2af" },
		{ at: 90, color: "#f38ba8" },
	]);
});
