export const DEFAULT_SKILLS_PATH = ".agents/skills";
export const SKILL_FILE_NAME = "SKILL.md";

export interface BuiltinSkill {
	name: string;
	content: string;
}

const GRAFANA_METRICS_SKILL = `---
name: grafana-metrics
description: "Author and debug live Grafana/Prometheus metric properties in Obsidian notes for the Grafana Metrics plugin. Use when a frontmatter property starts with promql:, or when adding CPU, RAM, storage, uptime, sparkline, unit, datasource, or refresh settings."
---

# Grafana metrics properties

Grafana Metrics replaces the displayed value of a frontmatter property with a live Prometheus chip when the value starts with \`promql:\`. The YAML frontmatter is never rewritten.

## Property syntax

~~~
promql:<expression>[;;<expression>...][|option|option...]
~~~

Options can appear in any order:

| Option | Effect |
| --- | --- |
| \`%\` or \`percent\` | append a percent sign |
| \`bytes\` | format byte values |
| \`duration\` or \`uptime\` | render seconds as \`1y 2mo 3d 4h 5m 6s\` |
| \`precision=2\` | fixed number of decimals |
| \`compact=true\` | compact numbers such as \`1.2k\` |
| \`range=1h\` | range query with a sparkline instead of an instant value |
| \`agg=sum\\|max\\|min\\|avg\` | aggregate several expressions (default \`avg\`) |

\`;;\` joins several expressions and \`|agg=\` combines their results.

Always wrap the whole YAML value in single quotes, because PromQL uses double quotes:

~~~yaml
cpu: 'promql:100 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100|%'
requests: 'promql:sum(http_requests_total{job="api"});;sum(http_requests_total{job="worker"})|agg=sum|range=6h'
~~~

## Template variables

\`$host\` (note name, lowercased and slugified), \`$datasource\`, \`$file\`, \`$path\`, \`$today\`, and every frontmatter field are substituted before the query is sent. Use \`\${name}\` for names containing dashes or dots, and \`$$name\` for a literal \`$name\`.

## Note-level overrides

- \`datasource: <uid-or-name>\` selects the Prometheus datasource. It is required when Grafana has more than one.
- \`refresh: 15\` (or \`refreshInterval\`) overrides the refresh interval; the minimum is 5 seconds.
- \`promql-options: "range=6h|agg=sum"\` applies options to the whole note, and \`<property>-options\` applies to one property.

Keeping options in frontmatter leaves the property value as pure PromQL.

## Styling

Icons, colours, and thresholds are per-property plugin settings, not note content. They are edited by right-clicking the property and choosing **Edit icon, colour and limits...**. Do not try to encode styling in frontmatter.

## Common mistakes

- Unbalanced brackets, quotes, or comments: the plugin rejects the query before sending it.
- Double-quoted YAML scalars break on embedded PromQL quotes; use single quotes.
- A missing \`datasource\` when several Prometheus datasources exist.
- Metric chips are desktop only; other platforms show a fallback.
- Unicode and multi-line expressions are supported, with no fixed length limit.
`;

const GRAFANA_PROMETHEUS_SKILL = `---
name: grafana-prometheus
description: "Pull real metric values from Grafana's Prometheus API while working in this vault. Use when you need a current value, want to validate a PromQL expression, or need datasource UIDs before writing promql: properties."
---

# Pulling Prometheus metrics from Grafana

Credentials come from the environment (\`GRAFANA_URL\`, \`GRAFANA_TOKEN\`), never from note content or frontmatter:

~~~sh
[ -n "$GRAFANA_URL" ] && [ -n "$GRAFANA_TOKEN" ] || echo "missing Grafana credentials"
~~~

If either variable is missing, source the credentials file that the Grafana Metrics plugin can write (adjust the path to the configured skills folder):

~~~sh
set -a; . .agents/skills/.credentials/grafana.env; set +a
~~~

Never print the token or copy it into notes. If the file does not exist, ask the user and stop: the token is sealed in Obsidian's secret storage and cannot be recovered by an agent. Do not inspect the keychain, Obsidian's configuration folder, or plugin internals for it. The Grafana URL is not a secret and is often in note frontmatter or in the plugin's data.json under monitor.grafanaUrl.

## Prefer Prometheus over SSH

For CPU, memory, disk, and uptime of a host, query Prometheus first. Notes frequently already hold the expressions: search the vault for the host name, reuse the note's \`promql:\` expressions, and replace \`$host\` with the host slug (the note name lowercased, with anything outside \`[a-z0-9._-]\` replaced by \`-\`). SSH, kubectl, and talosctl are fallbacks for when the metric is missing, not the first step.

## Discover datasources

~~~sh
curl -sS -H "Authorization: Bearer $GRAFANA_TOKEN" "$GRAFANA_URL/api/datasources" |
  jq -r '.[] | select(.type=="prometheus") | [.uid, .name] | @tsv'
~~~

## Instant query

~~~sh
curl -sS -G -H "Authorization: Bearer $GRAFANA_TOKEN" \\
  --data-urlencode 'query=up' \\
  "$GRAFANA_URL/api/datasources/proxy/uid/<uid>/api/v1/query" | jq '.data.result'
~~~

## Range query

~~~sh
curl -sS -G -H "Authorization: Bearer $GRAFANA_TOKEN" \\
  --data-urlencode 'query=rate(node_cpu_seconds_total{mode="idle"}[5m])' \\
  --data-urlencode "start=$(date -v-1H +%s 2>/dev/null || date -d '1 hour ago' +%s)" \\
  --data-urlencode "end=$(date +%s)" --data-urlencode 'step=60' \\
  "$GRAFANA_URL/api/datasources/proxy/uid/<uid>/api/v1/query_range" | jq '.data.result'
~~~

## Validate an expression

~~~sh
curl -sS -G -H "Authorization: Bearer $GRAFANA_TOKEN" \\
  --data-urlencode 'query=sum(rate(http_requests_total[5m])) by (job)' \\
  "$GRAFANA_URL/api/datasources/proxy/uid/<uid>/api/v1/format_query"
~~~

An empty response means the expression parses; a 400 carries Prometheus's error text.

## Grafana query endpoint

\`POST /api/ds/query\` accepts \`{"queries":[{"refId":"A","datasource":{"type":"prometheus","uid":"<uid>"},"expr":"up","instant":true}],"from":"now-5m","to":"now"}\`. It mirrors what the plugin does and supports several refIds in one request.

## Writing results back

- Put metric values in note body text or a \`promql:\` property, not as frozen numbers in frontmatter.
- URL-encode expressions; raw \`{}\`, \`"\`, and \`|\` break URLs.
`;

export const BUILTIN_SKILLS: readonly BuiltinSkill[] = [
	{ name: "grafana-metrics", content: GRAFANA_METRICS_SKILL },
	{ name: "grafana-prometheus", content: GRAFANA_PROMETHEUS_SKILL },
];

// Skills live inside the vault, so keep the path vault-relative and free of
// empty segments, "." and ".." so a bad setting can never escape the vault.
export function normalizeSkillsPath(raw: string | null | undefined): string {
	const segments = String(raw ?? "")
		.replace(/\\/g, "/")
		.split("/")
		.map((segment) => segment.trim())
		.filter((segment) => segment && segment !== "." && segment !== "..");
	return segments.length > 0 ? segments.join("/") : DEFAULT_SKILLS_PATH;
}

export function skillFilePath(basePath: string, skillName: string): string {
	return `${normalizeSkillsPath(basePath)}/${skillName}/${SKILL_FILE_NAME}`;
}

export function skillFolderPath(basePath: string, skillName: string): string {
	return `${normalizeSkillsPath(basePath)}/${skillName}`;
}

export const CREDENTIALS_FOLDER_NAME = ".credentials";
export const CREDENTIALS_FILE_NAME = "grafana.env";
// Everything in the credentials folder is local-only, including any file a
// future version adds, so a single wildcard keeps the token out of git.
export const CREDENTIALS_IGNORE_CONTENT =
	"# Written by Grafana Metrics: local agent credentials, never commit them.\n*\n";

export function credentialsFolderPath(basePath: string): string {
	return `${normalizeSkillsPath(basePath)}/${CREDENTIALS_FOLDER_NAME}`;
}

export function credentialsFilePath(basePath: string): string {
	return `${credentialsFolderPath(basePath)}/${CREDENTIALS_FILE_NAME}`;
}

export function credentialsIgnorePath(basePath: string): string {
	return `${credentialsFolderPath(basePath)}/.gitignore`;
}

// Single-quote for POSIX shells so tokens containing $, spaces, or quotes survive.
export function shellQuote(value: string): string {
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Render the env file agents source before querying Grafana. Returns an empty
 * string when there is nothing to share, so the caller can skip writing a file
 * that would only contain comments.
 */
export function renderCredentialsEnv(grafanaUrl: string, token: string): string {
	const url = grafanaUrl.trim();
	if (!url && !token) return "";
	const lines = [
		"# Written by Grafana Metrics for local AI agents.",
		"# Contains a Grafana token: do not commit, sync, or paste this file elsewhere.",
	];
	if (url) lines.push(`export GRAFANA_URL=${shellQuote(url)}`);
	if (token) lines.push(`export GRAFANA_TOKEN=${shellQuote(token)}`);
	return `${lines.join("\n")}\n`;
}

export interface SkillSyncState {
	enabled: boolean;
	shareCredentials: boolean;
	basePath: string;
	grafanaUrl: string;
	tokenSecretId: string;
	token: string;
}

/**
 * Key for skipping redundant syncs. The token value is part of the key (when
 * sharing is on) so rotating the token under the same secret ID still
 * rewrites the shared credentials file.
 */
export function skillSyncKey(state: SkillSyncState): string {
	return [
		state.enabled,
		state.shareCredentials,
		normalizeSkillsPath(state.basePath),
		state.grafanaUrl,
		state.tokenSecretId,
		state.shareCredentials ? state.token : "",
	].join("\n");
}

export interface SkillWrite {
	path: string;
	dir: string;
	content: string;
}

export interface SkillRemove {
	path: string;
	dir: string;
}

export interface SkillSyncPlan {
	writes: SkillWrite[];
	removes: SkillRemove[];
}

/**
 * Decide what to do with the built-in skills. Existing files are compared by
 * content so plugin updates refresh stale copies, and disabling the feature
 * removes the files again.
 */
export function planSkillSync(
	enabled: boolean,
	basePath: string,
	existing: Record<string, string | null>,
): SkillSyncPlan {
	const plan: SkillSyncPlan = { writes: [], removes: [] };
	for (const skill of BUILTIN_SKILLS) {
		const path = skillFilePath(basePath, skill.name);
		const dir = skillFolderPath(basePath, skill.name);
		const current = existing[skill.name] ?? null;
		if (!enabled) {
			if (current !== null) plan.removes.push({ path, dir });
			continue;
		}
		if (current !== skill.content) plan.writes.push({ path, dir, content: skill.content });
	}
	return plan;
}
