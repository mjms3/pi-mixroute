# MixRoute native web search verification

On 2026-12-12, the authenticated MixRoute catalog returned 273 IDs. The
extension's normal text and model policy filters retained 137 routes. The
smoke runner tried 93 of those with a known or candidate search request format;
the other 44 had no matching search format and were not probed. The test asked
for a Node.js release announcement and required both answer text and structured
source metadata. A URL in generated text alone did not pass.

| Search request | Probed | Verified |
| --- | ---: | ---: |
| OpenAI Responses `web_search_preview` | 41 | 26 |
| xAI Responses `web_search` | 8 | 8 |
| Anthropic Messages `web_search_20250305` | 14 | 10 |
| Gemini native `googleSearch` | 15 | 13 |
| Qwen Chat Completions `enable_search` | 15 | 0 |
| **Total** | **93** | **57** |

Exact passing IDs and their native search transports are in
[`web-search-models.ts`](../web-search-models.ts). The totals are for the union
of the initial sweep and targeted follow-up runs, not the number of HTTP calls.
The early GPT-5 and GPT-5.1 routes were retested with low reasoning effort.
Some Gemini requests timed out and passed on a repeat. Unverified routes include
requests rejected with 4xx/5xx, timeouts, and successful HTTP responses with no
verifiable search answer. In particular, Qwen's documented search parameter did
not yield structured sources in this sweep. These are account- and route-specific
observations, not claims that the remaining models can never search.

Separately, `gpt-6.2-sol` (Pi thinking level `low`) and `gemini-4-neon` completed
Pi 1.10.0 end-to-end tests: the main model emitted a tool call, the extension
queried that same model's native search endpoint, and the main model consumed
its result and answered with a citation. The catalog sweep itself tested native
search, not Pi function-calling for every row.

## Retest

With `MIXROUTE_API_KEY` already set in your environment, run:

```sh
# One potentially billable request per eligible model, six in flight at most.
npm run smoke:web-search -- --live

# Or check just a few exact IDs.
npm run smoke:web-search -- --live '--match=^(gpt-6\.2-sol|gemini-4-neon)$'
```

The runner prints JSON lines with IDs, transports, and pass/fail status; it
never reads Pi's credential file or prints prompts, results, or upstream error
bodies. It does not edit the verification table. Add an ID only after the exact
request format returns structured sources, and rerun an end-to-end Pi call when
adding a new transport. Pi enables the tool by default for verified models;
see the [README](../README.md#native-web-search) for how to disable it.
