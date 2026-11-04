import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import * as providerModels from "@oh-my-pi/pi-catalog/provider-models";

// omp's LiteLLM discovery ignores the effort levels the proxy declares (can1357/oh-my-pi#11353,
// fix pending in #16461). This keeps omp's own discovery and only applies what the proxy's
// /model/info declares: model_info.supported_reasoning_efforts as the ladder and
// litellm_params.reasoning_effort as the default. Models without a declaration are untouched.
// Delete this file once omp reads those fields itself.

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];
type Declared = { efforts: Effort[]; defaultLevel?: Effort };
// Leaves stay unknown: every field is checked before use.
type ModelInfoRow = {
	model_name?: unknown;
	model_info?: { supported_reasoning_efforts?: unknown };
	litellm_params?: { reasoning_effort?: unknown };
};

const isEffort = (value: unknown): value is Effort => EFFORTS.includes(value as Effort);

async function declaredLadders(baseUrl: string, apiKey: string | undefined): Promise<Map<string, Declared>> {
	const root = baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const response = await fetch(`${root}/model/info`, {
			headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
			signal: controller.signal,
		});
		if (!response.ok) return new Map();
		const body = (await response.json()) as { data?: ModelInfoRow[] };
		const ladders = new Map<string, Declared>();
		for (const row of Array.isArray(body.data) ? body.data : []) {
			const levels = row.model_info?.supported_reasoning_efforts;
			const efforts = Array.isArray(levels) ? EFFORTS.filter(effort => levels.includes(effort)) : [];
			if (typeof row.model_name !== "string" || efforts.length === 0) continue;
			const fallback = row.litellm_params?.reasoning_effort;
			ladders.set(row.model_name, { efforts, defaultLevel: isEffort(fallback) && efforts.includes(fallback) ? fallback : undefined });
		}
		return ladders;
	} catch {
		return new Map();
	} finally {
		clearTimeout(timer);
	}
}

export default function (pi: ExtensionAPI) {
	const { getDefaultModelDiscoveryBaseUrl, litellmModelManagerOptions } = providerModels;
	// An omp update that renames these leaves omp's built-in LiteLLM discovery in place.
	if (typeof getDefaultModelDiscoveryBaseUrl !== "function" || typeof litellmModelManagerOptions !== "function") return;

	pi.registerProvider("litellm", {
		fetchDynamicModels: async apiKey => {
			const baseUrl = getDefaultModelDiscoveryBaseUrl("litellm");
			if (!baseUrl) return [];
			const [models, ladders] = await Promise.all([
				litellmModelManagerOptions({ apiKey, baseUrl }).fetchDynamicModels(),
				declaredLadders(baseUrl, apiKey),
			]);
			return models.map(model => {
				const declared = ladders.get(model.id);
				if (!declared) return model;
				return {
					...model,
					reasoning: true,
					thinking: { mode: "effort", efforts: declared.efforts, defaultLevel: declared.defaultLevel },
					compat: { ...model.compat, supportsReasoningEffort: true },
				};
			});
		},
	});
}
