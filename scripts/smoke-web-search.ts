import { parseMixRouteCatalog } from "../catalog-validation.ts";
import { mapMixRouteCatalogToProviderModels } from "../model-catalog.ts";
import { searchMixRoute, type WebSearchApi } from "../web-search.ts";

const args = process.argv.slice(2);
const key = process.env.MIXROUTE_API_KEY?.trim();
if (!key || !args.includes("--live")) {
    throw new Error("Set MIXROUTE_API_KEY and pass --live to authorize one billable request per eligible route.");
}
const matches = args.filter((arg) => arg.startsWith("--match="));
if (
    args.some((arg) => arg !== "--live" && !arg.startsWith("--match=")) ||
    matches.length > 1 ||
    matches[0] === "--match="
) {
    throw new Error("Usage: npm run smoke:web-search -- --live [--match=REGEX]");
}
const filter = matches[0] ? new RegExp(matches[0].slice(8)) : undefined;
const response = await fetch("https://api.mixroute.ai/v1/models", {
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
});
if (!response.ok) throw new Error(`Catalog returned HTTP ${response.status}.`);
const catalog = parseMixRouteCatalog(await response.json());
const available = new Set(mapMixRouteCatalogToProviderModels(catalog, {}, { data: [] }).map(({ id }) => id));
const routes = (catalog.data ?? []).filter(({ id }) => available.has(id));
const candidates = routes.flatMap(({ id, supported_endpoint_types: endpoints = [] }) => {
    let api: WebSearchApi | undefined;
    if (endpoints.includes("openai-response")) api = id.startsWith("grok-") ? "xai-responses" : "responses";
    else if (id.startsWith("claude-") && endpoints.includes("anthropic")) api = "messages";
    else if (id.startsWith("gemini-") && endpoints.includes("gemini v1beta") && !id.includes("nano-banana"))
        api = "gemini";
    else if (id.startsWith("qwen") && endpoints.includes("openai")) api = "qwen-chat";
    return api ? [{ id, api }] : [];
});
const queue = candidates.filter(({ id }) => !filter || filter.test(id));
console.log(
    JSON.stringify({
        catalog: catalog.data?.length,
        piRoutes: available.size,
        candidates: candidates.length,
        tested: queue.length,
    }),
);
const query =
    "On nodejs.org, find the latest stable Node.js release announcement. Give just the release title and source URL.";
await Promise.all(
    Array.from({ length: 6 }, async () => {
        while (queue.length) {
            const { id, api } = queue.shift()!;
            try {
                const result = await searchMixRoute(id, api, query, key);
                console.log(JSON.stringify({ id, api, status: "verified", sourceCount: result.sources.length }));
            } catch (error) {
                console.log(
                    JSON.stringify({
                        id,
                        api,
                        status: "unverified",
                        reason: error instanceof Error ? error.message : "Unknown error",
                    }),
                );
            }
        }
    }),
);
