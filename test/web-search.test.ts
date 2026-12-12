import assert from "node:assert/strict";
import { test } from "node:test";
import { createMixRouteProviderConfig } from "../provider-config.ts";
import { parseWebSearch, searchMixRoute, webSearchRequest } from "../web-search.ts";
import { model } from "./helpers.ts";

const url = "https://example.org/article";
const answer = "A verified result";
const source = { title: "Article", url };
const expected = { text: answer, sources: [source] };
const responses = {
    output: [
        { type: "web_search_call", status: "completed" },
        {
            type: "message",
            content: [
                {
                    type: "output_text",
                    text: answer,
                    annotations: [
                        { type: "url_citation", ...source },
                        { type: "url_citation", ...source },
                        { type: "url_citation", url: "javascript:alert(1)" },
                    ],
                },
            ],
        },
    ],
};
const gemini = {
    candidates: [
        {
            content: { parts: [{ text: "Private reasoning", thought: true }, { text: answer }] },
            groundingMetadata: {
                webSearchQueries: ["query"],
                groundingChunks: [{ web: { uri: url, title: source.title } }],
            },
        },
    ],
};

test("only exact verified MixRoute IDs can advertise native search, regardless of cached metadata", () => {
    const configured = createMixRouteProviderConfig([
        { ...model("gemini-4-neon"), supportsWebSearch: false },
        model("gpt-6.2-sol"),
        { ...model("gemini-4-neon-sibling"), supportsWebSearch: true },
        model("toString"),
    ]).models;
    assert.deepEqual(
        configured.map((entry) => entry.supportsWebSearch),
        [true, true, false, false],
    );
    assert.equal(configured[0]?.api, "openai-completions", "search must not replace the ordinary chat transport");
});

test("native search request serializes the provider-specific tool without a chat history", () => {
    assert.deepEqual(webSearchRequest("gpt-6.2-sol", "responses", "query").body.tools, [
        { type: "web_search_preview" },
    ]);
    assert.equal(
        webSearchRequest("gemini-4-neon", "gemini", "query").path,
        "/v1beta/models/gemini-4-neon:generateContent",
    );
    assert.deepEqual(webSearchRequest("gemini-4-neon", "gemini", "query").body.tools, [{ googleSearch: {} }]);
    assert.equal(webSearchRequest("claude-opus-4-8", "messages", "query").headers?.["anthropic-version"], "2023-06-01");
    assert.deepEqual(webSearchRequest("grok-4.7", "xai-responses", "query").body.tools, [{ type: "web_search" }]);
    assert.equal(webSearchRequest("qwen3.7-max", "qwen-chat", "query").body.enable_search, true);
});

test("extracts native search sources from Responses, Messages, Gemini and chat annotations", () => {
    assert.deepEqual(parseWebSearch("responses", responses), expected);
    assert.deepEqual(parseWebSearch("xai-responses", responses), expected);
    assert.deepEqual(parseWebSearch("gemini", gemini), expected);
    assert.deepEqual(
        parseWebSearch("messages", {
            content: [
                { type: "web_search_tool_result", content: [{ type: "web_search_result", ...source }] },
                { type: "text", text: answer, citations: [{ type: "web_search_result_location", ...source }] },
            ],
        }),
        expected,
    );
    assert.deepEqual(
        parseWebSearch("qwen-chat", {
            choices: [{ message: { content: answer, annotations: [{ type: "url_citation", url_citation: source }] } }],
        }),
        expected,
    );
});

test("plain links, provider errors, missing grounding and missing answer do not count as search", () => {
    assert.equal(
        parseWebSearch("messages", {
            content: [
                { type: "text", text: url },
                { type: "web_search_tool_result", content: { type: "web_search_tool_result_error" } },
            ],
        }),
        undefined,
    );
    assert.equal(parseWebSearch("gemini", { candidates: [{ content: gemini.candidates[0]!.content }] }), undefined);
    assert.equal(parseWebSearch("responses", { output: [] }), undefined);
    assert.equal(parseWebSearch("responses", null), undefined);
});

test("sends the selected model query to MixRoute with only the inference key, and fails safely when ungrounded or rejected", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(responses));
    assert.deepEqual(await searchMixRoute("gpt-6.2-sol", "responses", "test query", "test-key"), expected);
    const [route, request] = fetch.mock.calls[0]!.arguments as unknown as [string, RequestInit];
    assert.equal(route, "https://api.mixroute.ai/v1/responses");
    assert.equal(request.redirect, "error");
    assert.deepEqual(request.headers, { authorization: "Bearer test-key", "content-type": "application/json" });
    const body = JSON.parse(String(request.body));
    assert.equal(body.model, "gpt-6.2-sol");
    assert.match(body.input, /test query$/);
    fetch.mock.mockImplementationOnce(async () => Response.json({}), 1);
    await assert.rejects(searchMixRoute("gpt-6.2-sol", "responses", "query", "key"), /no verifiable search/);
    fetch.mock.mockImplementationOnce(async () => new Response("private error detail", { status: 401 }), 2);
    await assert.rejects(
        searchMixRoute("gpt-6.2-sol", "responses", "query", "key"),
        /^Error: MixRoute web search returned HTTP 401\.$/,
    );
    assert.equal(fetch.mock.callCount(), 3);
});

test("propagates cancellation and enforces a deadline without retry", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async (_url: string, { signal }: RequestInit) => {
        // Keep the event loop alive while exercising AbortSignal.timeout's unref'd timer.
        const keepAlive = setTimeout(() => {}, 1000);
        try {
            signal?.throwIfAborted();
            return await new Promise<Response>((_resolve, reject) => {
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
        } finally {
            clearTimeout(keepAlive);
        }
    });
    const abort = new AbortController();
    const request = searchMixRoute("gemini-4-neon", "gemini", "query", "key", abort.signal);
    abort.abort();
    await assert.rejects(request, { name: "AbortError" });
    await assert.rejects(searchMixRoute("gemini-4-neon", "gemini", "query", "key", undefined, 1), {
        name: "TimeoutError",
    });
    assert.equal(fetch.mock.callCount(), 2);
});
