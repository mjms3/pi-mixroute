# pi-mixroute

A [pi](https://pi.dev) provider extension for [MixRoute](https://api.mixroute.ai).
It discovers MixRoute models, enriches their limits and estimated prices from
[models.dev](https://models.dev) and [OpenRouter](https://openrouter.ai), and uses
pi's built-in Chat Completions, Responses, and Anthropic Messages transports.

Requires **pi 1.10.0 or later** and **Node.js 22.19.0 or later**. Development and
request-contract tests are pinned to pi 1.10.0; older `@mariozechner/*` releases are
not supported. No build step or third-party runtime dependencies are required.

## Install

From a local checkout (works before publication):

```bash
pi install /absolute/path/to/pi-mixroute
# Or try it for one run without installing:
pi -e /absolute/path/to/pi-mixroute
```

Once this repository/package has been published:

```bash
pi install git:github.com/mjms3/pi-mixroute
# Or, after the npm release:
pi install npm:pi-mixroute
```

Pi packages execute with your user permissions. Review the source before installing.

## Authenticate and select a model

Inside pi, run `/login mixroute` and choose **Use an API key**, then select a model
with `/model`. Alternatively, set the environment variable before starting pi:

```bash
export MIXROUTE_API_KEY='your-key'
pi
```

Stored pi credentials take precedence over the environment fallback. For manual
configuration, merge this entry into `~/.pi/agent/auth.json` (do not replace your
other credentials):

```json
{
  "mixroute": { "type": "api_key", "key": "your-key" }
}
```

After first login, run `/mixroute-refresh` to discover account-specific models.
Existing `mixroute` entries in `models.json` compose above this extension and take
precedence for models they define.

## Budget tracking (optional)

When you select a MixRoute model, the extension shows your remaining account
balance in pi's footer, colour-coded (default thresholds):

| Balance        | Colour |
|----------------|--------|
| ≥ $40          | 🟢 green |
| $20 – $40      | 🟠 orange |
| < $20          | 🔴 red |

The MixRoute OpenAI-compatible API does not return financial budget data.
The balance is fetched from MixRoute's `GET /api/user/self` endpoint and
requires a **system access key** (an officially supported credential you
generate yourself) and your numeric **user ID**. To set it up:

1. Log into [api.mixroute.ai](https://api.mixroute.ai) in your browser
2. Open **Settings → System access key** and generate a key — it is shown **once**
   at generation time, so copy it immediately
3. Note your numeric user ID (shown on your account/settings page in MixRoute,
   or `uid` in Local Storage)
4. Add both to your auth.json entry:

```json
{
  "mixroute": {
    "type": "api_key",
    "key": "sk-...",
    "systemAccessKey": "your-system-access-key",
    "userId": 1234
  }
}
```

**Security:** the system access key grants the same access as signing in to your
account — not just read access to the balance. Store it only in your local
`auth.json`, and replace or disable it from **Settings → System access key** if
you stop using this extension or suspect the key was exposed.

Restart pi and select a MixRoute model. The balance appears in the footer.
If either credential is missing or the API call fails, nothing is shown.
Use `/mixroute-budget` for the full breakdown (balance + rate-limit usage).

The colour thresholds are configurable via a `budgetThresholds` object under
the `mixroute` key in `~/.pi/agent/settings.json` — `green` is the balance
(USD) at or above which the indicator is green, `amber` the balance at or
above which it is orange (below `amber` it is red). Both keys are optional:

```json
{
  "mixroute": {
    "budgetThresholds": { "green": 100, "amber": 25 }
  }
}
```

A trusted project's `.pi/settings.json` overrides the user-level value, and
the environment variables `MIXROUTE_BUDGET_GREEN` and `MIXROUTE_BUDGET_AMBER`
override both. Invalid values (non-numeric or negative) are ignored; an
inverted pair is normalized so green stays at or above amber. Both fall back
to the defaults ($40 / $20) when not configured. Thresholds are re-read at
each session start.

## Catalog discovery and offline behavior

- The extension registers the disk cache, or a bundled snapshot, before startup
  finishes. Startup and `pi --list-models` do not wait for network discovery.
- On the first `session_start`, a background refresh fetches MixRoute's
  authenticated `/v1/models` list and the two public metadata catalogs in parallel.
- Each attempt has a 10-second deadline. Transient failures get one retry after
  one second; authentication errors do not. Session shutdown cancels in-flight work.
- MixRoute is authoritative for membership and advertised endpoints. models.dev is
  preferred for metadata, with OpenRouter filling missing fields. If either
  metadata service fails or returns malformed data, missing fields fall back to
  the last cache and then defaults. Removed models are not restored from cache.
- If MixRoute is unavailable or there is no key, the cache is used; otherwise the
  bundled snapshot is used. Empty or invalid live catalogs never replace a good cache.
- Successful discovery is cached atomically at `~/.pi/agent/mixroute-models.json`.
  `PI_CODING_AGENT_DIR` changes the agent directory. The cache contains model
  metadata, **not credentials**, and has no expiration; it may be stale offline.

`/mixroute-refresh` explicitly refreshes the catalog and reports its source and any
warnings. Concurrent refreshes share one request. `PI_OFFLINE=1` disables automatic
startup refresh, **not** this explicit command or model inference. To refresh the
catalog used by `--list-models`, run the command in a session first.

Discovery sends your key only to MixRoute. models.dev and OpenRouter receive public
catalog GETs without credentials or conversation content, but see your IP address.
Inference sends prompts, tool definitions/results, and any attached images to
MixRoute and its selected upstream. This extension adds no telemetry.

## Compatibility and limitations

Claude routes use native Anthropic Messages when advertised (base URL without
`/v1`), enabling native thinking and prompt caching. Known adaptive generations get
`forceAdaptiveThinking` and their supported extended effort levels; legacy and
unknown generations do not get speculative adaptive settings. The Bedrock-incompatible
per-tool `eager_input_streaming` field is disabled.

GPT-5.6 and GPT-6.x routes use Responses to avoid MixRoute's Chat Completions rejection
of function tools combined with reasoning effort. Other chat routes use conservative
settings: `system` instead of `developer`, `max_tokens`, and no store, strict, or
generic reasoning-effort fields. Kimi K3 gets its model-specific reasoning replay
and deferred-tool controls. pi handles stream decoding, tool calls, usage, and aborts.

Non-chat routes are filtered by advertised endpoints and ID patterns. The manual
[denylist](model-policy.ts) retains routes that failed earlier smoke tests. Those
results are observations, not permanent provider guarantees: availability may depend
on the account or change upstream. A likely compatibility fix alone does not remove
an entry; retest a tool round-trip first.

Metadata is **estimated**, not a guarantee of MixRoute's limits, capabilities, or
billing. Public-catalog metadata known to differ from MixRoute is corrected by the
narrow, evidence-based table in `known-model-overrides.ts`; these corrections are
applied to live discovery, old caches, and the bundled snapshot. In particular,
`deepseek-v4-flash` is text-only (the separate `deepseek-v4-flash-vision-exp` route
retains image input). Unknown models default to a 131072-token context window and
4096 output tokens. Declared output is capped at 32768 and at the context window to
leave some headroom for prompt-estimation errors. These guesses can still cause
upstream errors; override inaccurate metadata in pi's `models.json`.

## Native web search

On Pi 1.10.0 or later, `mixroute_web_search` is available by default when a
verified MixRoute model is selected. To disable it, merge this into
`~/.pi/agent/settings.json` and run `/reload`:

```json
{
  "mixroute": { "webSearch": false }
}
```

A trusted project's `.pi/settings.json` can override this setting. For one run,
you can also use `pi --exclude-tools mixroute_web_search`.

`supportsWebSearch` is extension catalog metadata derived from an exact-model
[verification table](web-search-models.ts). It is not inferred from model
names, family membership, or advertised endpoints. The tool refuses unverified
models without sending a request and does not fall back to a different model.

A tool call makes one separate, potentially billable, native search request to
MixRoute using the **selected model** and your inference key. It sends only
the query, not the rest of the conversation, and returns a short answer with
source URLs. Avoid secrets in search queries. The main Pi session uses its
normal transport and function tools; it must be able to call a Pi tool to use
search. No extra API key is required.

See the [live smoke report](docs/WEB-SEARCH.md) for coverage and how
to retest it.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Models missing from `/model` | Authenticate, then run `/mixroute-refresh`. `--list-models` alone does not discover new models. |
| HTTP 401/403 | Check the key and account permissions. Stored credentials override `MIXROUTE_API_KEY`. |
| Cached/bundled catalog warning | Check network access to the three catalog services. Existing models remain available. |
| A route is absent | Check `model-policy.ts` and its advertised text endpoints; manual `models.json` entries can override filtering. |
| Cache appears corrupt | Remove only `mixroute-models.json`, then refresh. Do not delete `auth.json`. |
| Context/limit errors | Correct `contextWindow`/`maxTokens` through `models.json`; enrichment catalogs may describe a different upstream. |

## Development

```bash
npm ci --ignore-scripts
npm run check
```

`check` runs Biome lint/format checks, strict TypeScript, offline `node:test` tests
with coverage thresholds, and a real npm tarball/isolated pi CLI loading check.
Tests never use your credentials or make paid model calls. `npm run format` applies
formatting and safe lint fixes. Coverage is written to `coverage/`.

Regenerate the bundled snapshot explicitly:

```bash
MIXROUTE_API_KEY='your-key' npm run generate
```

Generation uses a disposable cache and refuses to overwrite the snapshot if either
metadata service fails. Review the diff; do not regenerate automatically in CI.
Do not pass credentials as command-line arguments.

### Optional live smoke test (paid)

```bash
MIXROUTE_API_KEY='your-key' SMOKE_MODELS='kimi-k3' npm run smoke
# Explicitly test the whole registered snapshot (can be expensive):
MIXROUTE_API_KEY='your-key' SMOKE_ALL=1 npm run smoke
```

The smoke runner uses isolated pi settings, disables built-in tools and other
extensions/skills, and requires a harmless echo-tool round-trip followed by `OK`.
It never reads your `auth.json`. It uses the bundled catalog, not live discovery;
regenerate first if you want to test newly added routes. Set
`SMOKE_INCLUDE_DENIED=1` to reintroduce denied models present in the snapshot for
retesting. This does **not** validate every built-in tool schema, images, long
contexts, or every reasoning level.

`SMOKE_CONCURRENCY` defaults to 2, `SMOKE_TIMEOUT_MS` to 90000, and `SMOKE_OUTPUT_DIR`
to `smoke-results/`. Results contain raw model output and errors; treat them as
sensitive even though the supplied key is redacted. They are ignored by git and
excluded from the npm package. Live smoke tests never run in GitHub Actions.

See [CONTRIBUTING.md](https://github.com/mjms3/pi-mixroute/blob/main/CONTRIBUTING.md)
for development/release checks and
[docs/REVIEW.md](https://github.com/mjms3/pi-mixroute/blob/main/docs/REVIEW.md)
for the provider comparison and remaining checks.

## License and attribution

[MIT](LICENSE). Discovery, caching, and compatibility code was adapted from
[pi-tokenrouter](https://github.com/liaowang11/pi-tokenrouter); its copyright notice
is preserved in `LICENSE` and [NOTICE](NOTICE). This is an independent integration,
not an official MixRoute package.
