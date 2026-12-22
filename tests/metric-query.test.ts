import assert from "node:assert/strict";
import test from "node:test";
import {
	applyTemplateVariables,
	matchMetricQuery,
	validateExpressionStructure,
} from "../src/lib/metric-query";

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

test("accepts Unicode, multiline, and long expressions", () => {
	const unicode = matchMetricQuery('promql:up{job="café"}');
	assert.equal(unicode?.expressions[0], 'up{job="café"}');
	const multiline = matchMetricQuery('promql:sum(\n  rate(http_requests_total[5m])\n)');
	assert.equal(multiline?.expressions[0], "sum(\n  rate(http_requests_total[5m])\n)");
	const long = matchMetricQuery(`promql:${"a".repeat(5000)}`);
	assert.equal(long?.expressions[0].length, 5000);
});

test("parses range, aggregation, precision, and compact options", () => {
	const query = matchMetricQuery("promql:a;;b|range=1h|agg=max|precision=3|compact=true");
	assert.deepEqual(query?.expressions, ["a", "b"]);
	assert.equal(query?.range, "1h");
	assert.equal(query?.aggregation, "max");
	assert.equal(query?.precision, 3);
	assert.equal(query?.compact, true);
});

test("parses options from a separate options string", () => {
	const query = matchMetricQuery("promql:a", "range=6h|agg=sum|unit=%");
	assert.equal(query?.range, "6h");
	assert.equal(query?.aggregation, "sum");
	assert.equal(query?.unit, "%");
});

test("rejects invalid range and aggregation options", () => {
	assert.equal(matchMetricQuery("promql:up|range=nope"), null);
	assert.equal(matchMetricQuery("promql:up|agg=median"), null);
	assert.equal(matchMetricQuery("promql:up|precision=9"), null);
});

test("detects structural PromQL errors", () => {
	assert.equal(validateExpressionStructure('up{job="api"}'), null);
	assert.match(validateExpressionStructure("sum(rate(x[5m])") ?? "", /unclosed '\('/);
	assert.match(validateExpressionStructure('up{job="api}') ?? "", /unterminated string/);
	assert.match(validateExpressionStructure("up}") ?? "", /unexpected '}'/);
});

test("substitutes variables but not inside comments", () => {
	const variables = { host: "node-01", "my-var": "value" };
	assert.equal(applyTemplateVariables('up{instance="$host"}', variables), 'up{instance="node-01"}');
	assert.equal(applyTemplateVariables("up # $host\n+ 1", variables), "up # $host\n+ 1");
	assert.equal(applyTemplateVariables("${my-var}-$host", variables), "value-node-01");
	assert.equal(applyTemplateVariables("$$host", variables), "$host");
});
