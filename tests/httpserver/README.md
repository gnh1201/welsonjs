# Tests for lib/httpserver.js

| File | What it checks |
|---|---|
| `core-tests.js` | The transport-independent part: request line and header parsing, limits, `Content-Length` and chunked bodies, `Expect: 100-continue`, keep-alive, pipelining, `HEAD`, routing, errors, static files (MIME types, index files, `../` and other unsafe paths, reparse points, `ETag` / `Last-Modified` / 304, byte ranges), timeouts, the connection limit and `close()`, and the `STD.EventTarget` events (`listening`, `connection`, `request`, `continue`, `error`, `close`, and per-connection `data` / `drain` / `close`). An in-memory socket and file system. ES3: it runs on Node.js and on the WSH JScript engine. |
| `winsock-e2e.js` | The default MSWinsock transport over real TCP with curl and raw sockets: binary uploads and downloads byte for byte, chunked uploads, 100-continue, keep-alive, pipelining, path traversal, a slow request head (408), 25 concurrent clients, a client that disconnects mid-request, shutdown, and that the Winsock events (`ConnectionRequest`, `DataArrival`, `SendComplete`) are dispatched as `STD.Event`. |
| `run-tests.sh` | Runs both (and, with `--wine`, `core-tests.js` under `wine cscript`). |

## Run

```bash
tests/httpserver/run-tests.sh            # Node.js and curl
tests/httpserver/run-tests.sh --wine     # also the JScript engine of Wine
```

On Windows, `cscript //nologo tests\httpserver\core-tests.js` runs the core tests on the real JScript engine.

Requirements: Node.js and curl; for `--wine`, Wine (`WINEPREFIX` as usual). With the `acorn` package installed, the script also checks that the files parse as ES3.

## Stand-ins

There is no MSWinsock, `WelsonJS.ManagedObject`, `ADODB.Stream` or WSH event binding on Linux, and Wine's `cscript` implements neither `WScript.CreateObject(progId, prefix)` nor `ADODB.Stream`. So `winsock-e2e.js` runs `lib/httpserver.js` unchanged on Node.js with stand-ins that behave like the COM objects:

* `CreateObject.make(progId, prefix)` connects events to global functions named `prefix + event`, as `WScript.CreateObject` does;
* `GetData(data, vbArray + vbByte)` fills `data` only when it is passed by reference, like the real control called from JScript; the server reads it through `lib/managedobject.js` (`ManagedObject.Wrap` and `ByRef`, #429), and the test checks that it did;
* `ADODB.Stream` converts text with the windows-1252 table of the WHATWG Encoding standard, and byte arrays are `SAFEARRAY` stand-ins read with `VBArray`.

## Not covered

Nothing here runs the real MSWinsock control, its licensing, its event timing, `WScript.Sleep` message pumping, or `ADODB.Stream` on Windows. See "Not verified" in the comment at the top of `lib/httpserver.js`.
