import assert from "node:assert/strict";
import test from "node:test";
import { matchMetricQuery } from "../metric-query";

test("keeps pipes inside PromQL strings", () => {
	const query = matchMetricQuery('promql:up{job=~"api|web"}');
	assert.equal(query?.expressions[0], 'up{job=~"api|web"}');
	assert.equal(query?.unit, "");
});

test("parses a unit after a quoted pipe", () => {
	const query = matchMetricQuery('promql:up{job=~"api|web"}|%');
	assert.equal(query?.expressions[0], 'up{job=~"api|web"}');
	assert.equal(query?.unit, "%");
});

test("parses range, aggregation, precision, and compact options", () => {
	const query = matchMetricQuery("promql:a;;b|range=1h|agg=max|precision=3|compact=true");
	assert.deepEqual(query?.expressions, ["a", "b"]);
	assert.equal(query?.range, "1h");
	assert.equal(query?.aggregation, "max");
	assert.equal(query?.precision, 3);
	assert.equal(query?.compact, true);
});

test("rejects invalid range and aggregation options", () => {
	assert.equal(matchMetricQuery("promql:up|range=nope"), null);
	assert.equal(matchMetricQuery("promql:up|agg=median"), null);
	assert.equal(matchMetricQuery("promql:up|precision=9"), null);
});
