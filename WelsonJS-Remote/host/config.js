/*
 * WelsonJS Remote - host configuration (JScript / ES3)
 * Keep this file ASCII-only: WSH reads .js files in the system ANSI code page.
 */
var RC_CONFIG = {
    // Relay server base URL (no trailing slash needed)
    serverUrl: "http://127.0.0.1:8080",

    // Session id: 3-64 chars of A-Z a-z 0-9 _ -
    sessionId: "my-pc",

    // Session key: 8-256 printable ASCII chars. The viewer must enter the same key.
    sessionKey: "CHANGE-ME-to-a-long-random-key",

    // Optional: must match RC_REGISTER_TOKEN on the relay if it is set there
    registerToken: "",

    // "primary" = primary monitor only, "all" = all monitors as one image
    screen: "primary",

    // Frames wider than this are scaled down before JPEG encoding
    maxWidth: 1280,

    // JPEG quality 10-95
    jpegQuality: 50,

    // Minimum time between captures
    frameIntervalMs: 200,

    // Re-send an unchanged frame at least this often (lets a restarted relay recover)
    keyframeIntervalMs: 3000,

    // Sleep between loop iterations (input polling granularity)
    pollIntervalMs: 30,

    // HTTP timeouts (resolve / connect / send / receive)
    requestTimeoutMs: 15000
};
