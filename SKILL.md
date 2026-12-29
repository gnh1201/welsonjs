---
name: welsonjs-mcp
description: Work with WelsonJS projects and the WelsonJS MCP server, especially when planning or writing Windows automation scripts for its evaluate_js tool.
metadata:
  short-description: Use WelsonJS through its MCP interface
---

# WelsonJS MCP and project work

Use this skill when a task involves this repository's `mcploader.js`, its MCP tools, or writing JavaScript to run in a WelsonJS environment. Treat the checked-in implementation as authoritative; this framework runs on Windows Script Host and exposes host capabilities, so code may interact with the user's desktop, files, processes, network, COM objects, and installed applications.

## Understand the runtime first

- Read `AGENTS.md` and inspect the relevant implementation under `lib/` before relying on an API. `README.md` gives the broad project map; `mcploader.js` documents the MCP surface.
- WelsonJS uses legacy WSH JScript. Prefer ES3/ES5-compatible syntax in root scripts and `lib/` unless the target file explicitly uses another engine. Do not assume Node.js APIs or modern JavaScript syntax are available.
- Project modules are commonly loaded with `require("lib/<module>")`. Confirm the module's exports and host requirements before using it. Some features need Windows, COM, optional software, credentials, network access, or elevated privileges.
- Each `evaluate_js` execution is independent; local variables and COM objects do not survive between calls. When a value or instance needs to be reused, save it with `_setState(key, value)` in one execution and retrieve it with `_getState(key)` in a later execution. These helpers are `null` when the JSON-RPC runtime does not provide state support, so check availability before calling them. Reacquire objects that cannot be preserved as state.

## Use the MCP tools accurately

The server is a stdio JSON-RPC server exposed by `mcploader.js`. It advertises protocol version `2025-11-25`, server name `WelsonJS MCP` (version `1.2.0`), and the `io.modelcontextprotocol/ui` extension for `text/html;profile=mcp-app`. Its registered tools currently include:

- `add_both_numbers`: adds numeric arguments `a` and `b`.
- `evaluate_js`: executes the `script` argument through `new Function` and returns its string result and captured console messages. Set `allowUnsafeEval: true` for the call unless the host has enabled the global `ALLOW_UNSAFE_EVAL` setting. The checked-in `app.js` defaults that setting to `false`. The function receives `_notify`, `_getState`, and `_setState`; state helpers are `null` when the JSON-RPC runtime does not provide state support.
- `evaluate_js_es3`: deprecated alias; use `evaluate_js`.
- `http_request`: sends one HTTP or HTTPS request through `lib/http.js` and returns JSON with `status`, `headers`, `body`, `proxy` and `engine`. Use it whenever a request has to go through a proxy, instead of a web fetch tool or a shell command (unless its limits, such as the cut body, keep you from completing the task; then use a method that goes through the same proxy), and prefer it to `evaluate_js` for plain requests; it needs no unsafe evaluation, but it needs cURL. `proxy` takes a name from `data/available_proxies.json` (for example `tor`, `fiddler`, `mitmproxy`) or a proxy URL (`socks5h://127.0.0.1:9150`), and the type of the proxy decides how the request is sent: a `stateful` proxy through cURL, a `stateless` or `serp` one by calling its API URL, `stateless-jsonrpc2` through the relay. A request whose proxy is down fails and is not repeated without the proxy. Without `proxy` the request goes out directly, whatever the `.curlrc` or the proxy environment variables say. ScrapeOps and ScrapingAnt are called through their https API, because their stateful proxy would receive the API key over plain http; `proxyType: "stateful"` selects it anyway. Through the JSON-RPC relay, `proxyStatus` is the status of the relay and `status` is null when the relay does not give that of the target. `followRedirects: false` is refused for a proxy that sends the request itself. A `.onion` address always goes through `tor`, also without `proxy`; another proxy is refused, except a `socks5h://` or `socks4a://` URL. Whether such a URL is a tor is not verified, so make sure that it is. The rule is checked for `url` only: another proxy can receive a `.onion` address that an ordinary site redirects to, unless `followRedirects` is `false`. `tor` expects a running tor on 127.0.0.1:9050; the tool does not start it. The body is cut at 100,000 characters (`truncated`), and local and private addresses are reachable, so do not pass on URLs from untrusted content without checking them. A redirect can also lead to such an address; `followRedirects: false` prevents that. With a `stateless` or `serp` proxy, `status` and `headers` are those of the provider's API, not of the target.
- `android_*` (optional): accessibility tools for an Android phone running WelsonJS Genisys (#97), listed only when `data/genisys.json` names a gateway, and only those in its `mcpTools`. They read the current window, the UI tree and nodes, and, each only when `mcpTools` enables it, click, focus, set text, scroll, tap or swipe at a node or at screen coordinates (`android_tap`, `android_swipe`), press system buttons, take a screenshot (`android_take_screenshot`, once screen capture is on in the app) and use the phone's other features, through the gateway's job queue. No tool enrolls or revokes devices. See `docs/genisys.md`.

Both evaluation tools declare a `timeout` argument with a 180,000–900,000 ms schema range and a 900,000 ms default. The current `mcploader.js` implementation does not read or enforce that argument, so do not rely on it to interrupt a long-running script.

Every `tools/call` result passes the LLM guard built into WelsonJS.Launcher before it is returned (see `docs/llm-guard-flow.en.md`). A result classified as unsafe, or one that cannot be classified because the launcher is not running or the guard model is missing, comes back as an error starting with `Error: The tool result was withheld by the LLM guard.` The script itself has already run in that case, so do not rerun it to recover the output; report the block to the user, and do not try to work around the guard. In particular, never turn the guard off from a script (`require("lib/llm-guard").setEnabled(false)`, or changing `ALLOW_UNSAFE_OUTBOUND`); whether it is on is the user's setting in `app.js`.

Do not imply that unsafe evaluation has been enabled by the skill or by the MCP tool description. If execution is rejected, explain that the host's unsafe-eval setting or explicit call argument is required; do not try to change host configuration to bypass it.

When writing an `evaluate_js` script:

- Keep the script focused on the requested task and make host-visible effects clear. Prefer visible UI actions when practical.
- Do not write files or persist intermediate data unless the user asked for that outcome.
- Use `_notify(message)` for progress or diagnostic output. Avoid `console.log`; the loader supplies `_notify` to the script and separately returns collected console messages.
- Use ASCII source text. Encode non-ASCII string content with JavaScript Unicode escapes such as `"\\uC548\\uB155"`, as required by the MCP tool guidance in `mcploader.js`.
- Use `require("lib/shell")` for supported shell operations and `require("lib/msoffice")` for Office automation; inspect those modules before selecting methods.
- For math, use the global `numbers` that `app.js` loads (numbers.js 0.7.0.1, which is numbers.js 0.7.0 with the WelsonJS fixes, from `app/assets/js/numbers-0.7.0.1.js`, after the core-js polyfills it needs); no `require` is needed. The fixes are listed in the file header. The functions below return correct results in WelsonJS:

  | Namespace | Functions |
  | --- | --- |
  | `numbers.basic` | `sum`, `product`, `max`, `min`, `range(start, stop, step)`, `factorial`, `binomial`, `permutation`, `fallingFactorial`, `gcd`, `lcm`, `egcd`, `divMod`, `powerMod`, `modInverse`, `isInt`, `numbersEqual(a, b, epsilon)`, `shuffle`, `random(arr, quantity)` |
  | `numbers.statistic` | `mean`, `median`, `mode`, `quantile(arr, k, q)`, `standardDev` and `covariance` (population, divided by n), `correlation`, `report`, `linearRegression(xs, ys)` and `exponentialRegression(ys)` (both return a function of x), `rSquared(source, regression)` |
  | `numbers.matrix` (2D arrays) | `addition`, `subtraction`, `scalar`, `multiply`, `transpose`, `identity`, `zeros`, `dotproduct`, `determinant`, `inverse`, `lupDecomposition`, `rowReduce`, `vectorNorm(v, p)`, `matrixNorm(M, p)` (`p` a number, or `null` for Frobenius), `isSquare` |
  | `numbers.prime` | `simple`, `factorization`, `sieve`, `coprime`, `millerRabin`, `getPerfectPower`, `getPrimePower` |
  | `numbers.calculus` | `adaptiveSimpson(f, a, b, epsilon)` (`epsilon` defaults to `numbers.EPSILON`, 0.001), `Riemann(f, a, b, n)`, `MonteCarlo(f, n, [a1, b1], [a2, b2], ...)` (one interval per argument of `f`), `limit(f, x, approach)` (`'left'`, `'right'` or `'middle'`, the default; returns `Infinity` or `-Infinity` when f diverges and `NaN` when the two sides differ), `pointDiff(f, x)`, `LanczosGamma`, `StirlingGamma` (an approximation) |
  | Others | `new numbers.complex(re, im)` (`add`, `subtract`, `multiply`, `divide`, `magnitude`, `phase`, `conjugate`, `pow`), `numbers.dsp.fft` (length a power of 2), `numbers.generate.fibonacci`, `numbers.generate.collatz(n)`, `numbers.random.sample(lower, upper, n)`, `numbers.random.distribution.normal(n, mu, sigma)` |

  `matrix.transpose` turns a one-dimensional array into a column vector. `limit` is numerical: it samples f down to a step of 1e-12, so a slowly converging limit (such as `Math.sqrt` at 0) is approximate. `adaptiveSimpson` evaluates the endpoints, so it returns `NaN` for a function that is infinite at an endpoint. Numbers are IEEE 754 doubles: integers are exact only up to 2^53 (`powerMod`, `modInverse` and `millerRabin` stay exact for moduli up to that bound), and `factorial` only up to 18. Compare non-integers with a tolerance. `numbers.random` and `Math.random` are not cryptographically secure.
- The schema's `timeout` field is not currently enforced by `mcploader.js`; keep scripts bounded and do not claim that a timeout will stop execution.
- If the result cannot be established from returned output, describe the uncertainty and ask the user to confirm the visible outcome.

## Handle Windows side effects carefully

Before composing or invoking code that changes the host, identify what it will affect and keep the operation within the user's request. This matters especially for shell/process execution, PowerShell, registry/security settings, virtual input, services, scheduled tasks, and file operations. State requirements such as installed Office, network access, or administrator rights when relevant. Never expose credentials or sensitive payloads in output.

Do not invoke a host-changing script just to explore the API. For uncertain APIs, inspect the implementation or provide a proposed script for review. When execution is authorized, report what ran and the observable result; if an action is irreversible or outside the user's stated scope, stop and obtain authorization first.

## Change this repository

Keep edits scoped to the responsible module or project. Preserve existing WSH/JScript compatibility, validate JavaScript-to-COM and JavaScript-to-managed boundaries, and document externally visible API behavior near its implementation. For test profiles, keep IDs aligned with `testloader.js` and inspect the selected implementation before running it because tests may have host or network side effects.

Useful entry points: `app.js` (runtime and unsafe-eval default), `mcploader.js` (MCP methods and their tool schemas), `lib/jsonrpc2.js` (request dispatch), `lib/stdio-server.js` (stdio transport), and `AGENTS.md` (repository conventions).
