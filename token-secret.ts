export const LEGACY_SECRET_TOKEN_ID = "grafana-metrics-token";

// Earlier versions stored the token under a fixed secret ID, and the settings
// control could store the secret's ID as if it were the token itself. Recover
// the secret ID so existing installs keep working after the upgrade.
export function recoverTokenSecretId(
	availableSecretIds: string[],
	legacyValue: string | null,
): string {
	const legacyReference = legacyValue?.trim() ?? "";
	if (legacyReference && availableSecretIds.includes(legacyReference)) {
		return legacyReference;
	}
	if (legacyValue) return LEGACY_SECRET_TOKEN_ID;
	const grafanaSecrets = availableSecretIds.filter((id) =>
		id.toLocaleLowerCase().includes("grafana"),
	);
	return grafanaSecrets.length === 1 ? grafanaSecrets[0] : "";
}
