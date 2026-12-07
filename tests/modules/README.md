# Tests for lib/ modules

Each `<name>-tests.js` tests `lib/<name>.js`. The tests are ES3 and use only stand-ins written in the test file, so they run on Node.js and on the WSH JScript engine (`cscript`), on Windows or under Wine.

| File | What it checks |
|---|---|
| `punycode-tests.js` | `lib/punycode.js`: the sample strings of RFC 3492 section 7.1 in both directions, code points beyond the BMP, host names and e-mail addresses (`encode`/`decode`, the dots U+3002, U+FF0E and U+FF61), invalid input, and that loading the module needs no other module (no network). |

## Run

```bash
tests/modules/run-tests.sh                  # every module, Node.js
tests/modules/run-tests.sh --wine           # also the JScript engine of Wine
tests/modules/run-tests.sh --wine punycode  # one module
```

On Windows: `cscript //nologo tests\modules\punycode-tests.js`.

With the `acorn` package installed (for example through `NODE_PATH`), the script also checks that the module and its test parse as ES3.
