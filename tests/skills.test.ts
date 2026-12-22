import assert from "node:assert/strict";
import test from "node:test";
import {
	BUILTIN_SKILLS,
	CREDENTIALS_IGNORE_CONTENT,
	DEFAULT_SKILLS_PATH,
	credentialsFilePath,
	credentialsIgnorePath,
	normalizeSkillsPath,
	planSkillSync,
	renderCredentialsEnv,
	shellQuote,
	skillFilePath,
	skillSyncKey,
} from "../src/lib/skills";

const skill = BUILTIN_SKILLS[0];

test("defaults the skills path when empty", () => {
	assert.equal(normalizeSkillsPath(""), DEFAULT_SKILLS_PATH);
	assert.equal(normalizeSkillsPath(undefined), DEFAULT_SKILLS_PATH);
});

test("normalizes the skills path to a vault-relative folder", () => {
	assert.equal(normalizeSkillsPath(" /agents//skills/ "), "agents/skills");
	assert.equal(normalizeSkillsPath("agents\\skills"), "agents/skills");
	assert.equal(normalizeSkillsPath("../agents/./skills"), "agents/skills");
});

test("builds the skill file path", () => {
	assert.equal(skillFilePath(".agents/skills", skill.name), `.agents/skills/${skill.name}/SKILL.md`);
	assert.equal(skillFilePath("", skill.name), `${DEFAULT_SKILLS_PATH}/${skill.name}/SKILL.md`);
});

test("keeps skill frontmatter a flat mapping", () => {
	for (const item of BUILTIN_SKILLS) {
		const frontmatter = item.content.split("---")[1] ?? "";
		for (const line of frontmatter.split("\n").filter((entry) => entry.trim())) {
			const separator = line.indexOf(":");
			assert.ok(separator > 0, `${item.name}: ${line} is not a key/value pair`);
			const value = line.slice(separator + 1).trim();
			assert.ok(value.length > 0, `${item.name}: ${line} has an empty value`);
			const quoted = /^".*"$/.test(value) || /^'.*'$/.test(value);
			if (!quoted) {
				assert.ok(!value.includes(": "), `${item.name}: ${line} needs quoting`);
			}
		}
	}
});

test("writes every skill when none exist", () => {
	const plan = planSkillSync(true, ".agents/skills", {});
	assert.equal(plan.writes.length, BUILTIN_SKILLS.length);
	assert.equal(plan.removes.length, 0);
	for (const write of plan.writes) {
		assert.equal(write.dir, `.agents/skills/${write.path.split("/").at(-2)}`);
	}
});

test("keeps identical skills untouched", () => {
	const existing = Object.fromEntries(BUILTIN_SKILLS.map((item) => [item.name, item.content]));
	const plan = planSkillSync(true, ".agents/skills", existing);
	assert.deepEqual(plan.writes, []);
	assert.deepEqual(plan.removes, []);
});

test("rewrites skills whose content differs", () => {
	const plan = planSkillSync(true, ".agents/skills", { [skill.name]: "outdated" });
	const write = plan.writes.find((item) => item.path === skillFilePath(".agents/skills", skill.name));
	assert.ok(write);
	assert.equal(write.content, skill.content);
});

test("removes installed skills when disabled", () => {
	const existing = Object.fromEntries(BUILTIN_SKILLS.map((item) => [item.name, item.content]));
	const plan = planSkillSync(false, ".agents/skills", existing);
	assert.deepEqual(plan.writes, []);
	assert.equal(plan.removes.length, BUILTIN_SKILLS.length);
	assert.equal(plan.removes[0].dir, `.agents/skills/${skill.name}`);
});

test("does nothing when disabled and no skills are installed", () => {
	const plan = planSkillSync(false, ".agents/skills", {});
	assert.deepEqual(plan.writes, []);
	assert.deepEqual(plan.removes, []);
});

test("puts the credentials file in an ignored folder", () => {
	assert.equal(
		credentialsFilePath(".agents/skills"),
		".agents/skills/.credentials/grafana.env",
	);
	assert.equal(credentialsFilePath(""), `${DEFAULT_SKILLS_PATH}/.credentials/grafana.env`);
	assert.equal(
		credentialsIgnorePath(".agents/skills"),
		".agents/skills/.credentials/.gitignore",
	);
	assert.match(CREDENTIALS_IGNORE_CONTENT, /^\*$/m);
});

test("quotes shell values so tokens survive sourcing", () => {
	assert.equal(shellQuote("plain"), "'plain'");
	assert.equal(shellQuote("a b$c"), "'a b$c'");
	assert.equal(shellQuote("it's"), "'it'\\''s'");
});

test("renders the credentials env file", () => {
	const env = renderCredentialsEnv("https://grafana.example.com", "glsa_token");
	assert.match(env, /^# Written by Grafana Metrics/m);
	assert.match(env, /^export GRAFANA_URL='https:\/\/grafana\.example\.com'$/m);
	assert.match(env, /^export GRAFANA_TOKEN='glsa_token'$/m);
	assert.ok(env.endsWith("\n"));
});

test("skips the credentials file when there is nothing to share", () => {
	assert.equal(renderCredentialsEnv("", ""), "");
	assert.match(renderCredentialsEnv("https://grafana.example.com", ""), /GRAFANA_URL/);
	assert.doesNotMatch(renderCredentialsEnv("https://grafana.example.com", ""), /GRAFANA_TOKEN/);
});

test("changes the sync key when the token rotates under the same secret id", () => {
	const base = {
		enabled: true,
		shareCredentials: true,
		basePath: ".agents/skills",
		grafanaUrl: "https://grafana.example.com",
		tokenSecretId: "grafana-metrics-token",
		token: "old-token",
	};
	assert.equal(skillSyncKey(base), skillSyncKey({ ...base }));
	assert.notEqual(skillSyncKey(base), skillSyncKey({ ...base, token: "new-token" }));
	assert.equal(skillSyncKey({ ...base, basePath: "/agents//skills/" }), skillSyncKey({ ...base, basePath: "agents/skills" }));
});

test("ignores the token in the sync key when sharing is off", () => {
	const base = {
		enabled: true,
		shareCredentials: false,
		basePath: ".agents/skills",
		grafanaUrl: "https://grafana.example.com",
		tokenSecretId: "grafana-metrics-token",
		token: "",
	};
	assert.equal(skillSyncKey(base), skillSyncKey({ ...base, token: "other-token" }));
});
