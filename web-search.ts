import { isRecord } from "./catalog-validation.ts";

export type WebSearchApi = "responses" | "xai-responses" | "messages" | "gemini" | "qwen-chat";
type Source = { title: string; url: string };

function records(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function webSearchRequest(id: string, api: WebSearchApi, query: string) {
    const prompt = `Search the web for the following query. Give a brief answer grounded in the sources.\n\n${query}`;
    switch (api) {
        case "responses":
        case "xai-responses":
            return {
                path: "/v1/responses",
                body: {
                    model: id,
                    input: prompt,
                    max_output_tokens: 1200,
                    ...(api === "responses" && /^gpt-(?:5(?:-|$|\.1(?:-|$)|\.6(?:-|$))|6[.-])/.test(id)
                        ? { reasoning: { effort: "low" } }
                        : {}),
                    tools: [{ type: api === "responses" ? "web_search_preview" : "web_search" }],
                },
            };
        case "messages":
            return {
                path: "/v1/messages",
                headers: { "anthropic-version": "2023-06-01" },
                body: {
                    model: id,
                    max_tokens: 800,
                    messages: [{ role: "user", content: prompt }],
                    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }],
                },
            };
        case "gemini":
            return {
                path: `/v1beta/models/${encodeURIComponent(id)}:generateContent`,
                body: {
                    contents: [{ role: "user", parts: [{ text: prompt }] }],
                    tools: [{ googleSearch: {} }],
                    generationConfig: { maxOutputTokens: 1200 },
                },
            };
        case "qwen-chat":
            return {
                path: "/v1/chat/completions",
                body: {
                    model: id,
                    messages: [{ role: "user", content: prompt }],
                    enable_search: true,
                    search_options: { search_strategy: "standard", forced_search: true },
                    max_tokens: 1200,
                },
            };
    }
}

export function parseWebSearch(api: WebSearchApi, value: unknown): { text: string; sources: Source[] } | undefined {
    if (!isRecord(value)) return;
    const text: string[] = [];
    const sources = new Map<string, Source>();
    const addText = (part: unknown) => {
        if (typeof part === "string" && part.trim()) text.push(part.trim());
    };
    const addSource = (url: unknown, title: unknown) => {
        if (typeof url !== "string" || !URL.canParse(url) || !/^https?:\/\//i.test(url)) return;
        sources.set(url, { url, title: typeof title === "string" && title.trim() ? title : url });
    };
    if (api === "responses" || api === "xai-responses") {
        for (const output of records(value.output)) {
            if (output.type !== "message") continue;
            for (const part of records(output.content)) {
                if (part.type !== "output_text") continue;
                addText(part.text);
                for (const citation of records(part.annotations)) {
                    if (citation.type === "url_citation") addSource(citation.url, citation.title);
                }
            }
        }
    } else if (api === "messages") {
        for (const part of records(value.content)) {
            if (part.type === "text") {
                addText(part.text);
                for (const citation of records(part.citations)) {
                    if (citation.type === "web_search_result_location") addSource(citation.url, citation.title);
                }
            } else if (part.type === "web_search_tool_result") {
                for (const result of records(part.content)) {
                    if (result.type === "web_search_result") addSource(result.url, result.title);
                }
            }
        }
    } else if (api === "gemini") {
        for (const candidate of records(value.candidates)) {
            if (isRecord(candidate.content)) {
                for (const part of records(candidate.content.parts)) if (part.thought !== true) addText(part.text);
            }
            const metadata = candidate.groundingMetadata;
            if (!isRecord(metadata) || !Array.isArray(metadata.webSearchQueries) || !metadata.webSearchQueries.length)
                continue;
            for (const chunk of records(metadata.groundingChunks)) {
                if (isRecord(chunk.web)) addSource(chunk.web.uri, chunk.web.title);
            }
        }
    } else {
        for (const choice of records(value.choices)) {
            if (!isRecord(choice.message)) continue;
            addText(choice.message.content);
            for (const citation of records(choice.message.annotations)) {
                if (citation.type === "url_citation" && isRecord(citation.url_citation)) {
                    addSource(citation.url_citation.url, citation.url_citation.title);
                }
            }
        }
    }
    if (text.length && sources.size) {
        return { text: text.join("\n\n").slice(0, 8000), sources: [...sources.values()].slice(0, 8) };
    }
}

export async function searchMixRoute(
    id: string,
    api: WebSearchApi,
    query: string,
    key: string,
    signal?: AbortSignal,
    timeoutMs = 25_000,
) {
    const request = webSearchRequest(id, api, query);
    const deadline = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const response = await fetch(`https://api.mixroute.ai${request.path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...request.headers },
        body: JSON.stringify(request.body),
        redirect: "error",
        signal: requestSignal,
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`MixRoute web search returned HTTP ${response.status}.`);
    }
    const payload: unknown = await response.json().catch(() => {
        requestSignal.throwIfAborted();
        throw new Error("MixRoute web search returned an invalid JSON response.");
    });
    const result = parseWebSearch(api, payload);
    if (!result) throw new Error("MixRoute returned no verifiable search answer with sources.");
    return result;
}
