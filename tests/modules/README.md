# Tests for lib/ modules

Each `<name>-tests.js` tests `lib/<name>.js`. The tests are ES3 and use only stand-ins written in the test file, so they run on Node.js and on the WSH JScript engine (`cscript`), on Windows or under Wine.

| File | What it checks |
|---|---|
| `llamacpp-tests.js` | `lib/llamacpp.js` with a stand-in for `lib/http` (no launcher): `systemOne()` with `choice`, `noul` and `score` questions (the request to `/llamacpp/systemone`, the question order, `files`/`images`, a `null` state, the answers returned unchanged and not as a chat completion), its checks before any request, launcher and llama-server errors, and the paths of `loadModel`, `chat` and `embed`. |
| `punycode-tests.js` | `lib/punycode.js`: the sample strings of RFC 3492 section 7.1 in both directions, code points beyond the BMP, host names and e-mail addresses (`encode`/`decode`, the dots U+3002, U+FF0E and U+FF61), invalid input, and that loading the module needs no other module (no network). |
| `cookie-tests.js` | `lib/cookie.js`: `parse()` (quotes, empty values, values written with `escape()` by version 0.1) and `serialize()` (encoding, `expires` as an HTTP date, `max-age`, path, domain, SameSite, secure, refused `;` in attributes), and the cookie object on a page stand-in that applies each write like a browser: `set`/`add`, `get`, `has`, `keys`, `getAll`, `remove`, `clear`, the default options and what happens without a document. |
| `task-tests.js` | `lib/task.js`: task chains with delays, order by due time, `TASK.stop()` from a running task, results, fail tasks, cancelled tasks, `size`/`timeToNext`/`isEmpty`, and the timers (`setTimeout` with arguments, `setInterval`, `clearTimeout`/`clearInterval`, timers set from timers, `TASK.run()` until none is left), with a fake clock and once with the real clock. |
| `uri-tests.js` | `lib/uri.js`: `parseQueryString()` as `uriloader.js` uses it (arrays for repeated names, brackets as `/`, `+` as a space, empty pairs, fragments, malformed escapes), `buildQueryString()` and the round trip, `parse()`/`format()` (userinfo, IPv6 hosts, ports, empty authority as in `welsonjs:///`, absent and empty parts, relative references), and `resolve()` with every example of RFC 3986 section 5.4. |

## Run

```bash
tests/modules/run-tests.sh                  # every module, Node.js
tests/modules/run-tests.sh --wine           # also the JScript engine of Wine
tests/modules/run-tests.sh --wine punycode  # one module
```

On Windows: `cscript //nologo tests\modules\punycode-tests.js`.

Wine's `cscript` does not print an uncaught error; the script then reports that no summary line came.

With the `acorn` package installed (for example through `NODE_PATH`), the script also checks that the module and its test parse as ES3.
