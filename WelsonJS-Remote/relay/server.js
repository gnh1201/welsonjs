'use strict';
/**
 * WelsonJS Remote - Relay server
 *
 * - Node.js 18+ / 외부 npm 의존성 없음
 * - 호스트(Windows JScript)와 뷰어(브라우저) 사이에서 화면 프레임과 입력 이벤트를 중계
 * - 뷰어 정적 파일(../viewer)도 함께 서빙
 *
 * 환경변수
 *   PORT               (기본 8080)
 *   BIND               (기본 0.0.0.0)
 *   RC_REGISTER_TOKEN  (선택) 설정 시 새 세션을 만들 때 호스트가 X-RC-Register 헤더로 이 값을 보내야 함
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const BIND = process.env.BIND || '0.0.0.0';
const REGISTER_TOKEN = process.env.RC_REGISTER_TOKEN || '';
const VIEWER_DIR = path.resolve(__dirname, '..', 'viewer');

const SESSION_IDLE_MS = 10 * 60 * 1000;   // 호스트가 이 시간 동안 안 보이면 세션 삭제
const HOST_ONLINE_MS = 5000;              // 마지막 호스트 요청 후 이 시간 이내면 온라인
const LONG_POLL_MS = 10000;               // 뷰어 프레임 롱폴링 대기 시간
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_QUEUE = 2000;
const MAX_EVENTS_PER_REQUEST = 300;
const MAX_WAITERS_PER_SESSION = 32;
const AUTH_FAIL_LIMIT = 10;
const AUTH_BLOCK_MS = 10 * 60 * 1000;

const SID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const KEY_RE = /^[\x21-\x7e]{8,256}$/;
const FRAME_RE = /^FRAME (\d{1,5}) (\d{1,5}) (\d{1,5}) (\d{1,5}) ([A-Za-z0-9+/=]+)\s*$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png'
};

const CSP = "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** @type {Map<string, any>} */
const sessions = new Map();
/** @type {Map<string, {count:number, first:number, until:number}>} */
const authFails = new Map();

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest();
}

function safeEqual(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clientIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function isBlocked(ip) {
  const r = authFails.get(ip);
  if (!r || !r.until) return false;
  if (r.until > Date.now()) return true;
  authFails.delete(ip);
  return false;
}

function recordFail(ip) {
  const now = Date.now();
  let r = authFails.get(ip);
  if (!r || now - r.first > AUTH_BLOCK_MS) r = { count: 0, first: now, until: 0 };
  r.count += 1;
  if (r.count >= AUTH_FAIL_LIMIT) {
    r.until = now + AUTH_BLOCK_MS;
    log(`auth blocked: ${ip}`);
  }
  authFails.set(ip, r);
}

function send(res, status, body, headers) {
  if (res.headersSent || res.destroyed) return;
  const h = Object.assign({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {});
  let buf = body;
  if (buf === undefined || buf === null) buf = '';
  if (typeof buf === 'string') {
    buf = Buffer.from(buf, 'utf8');
    if (!h['Content-Type']) h['Content-Type'] = 'text/plain; charset=utf-8';
  }
  if (status !== 204) h['Content-Length'] = buf.length;
  res.writeHead(status, h);
  res.end(status === 204 ? undefined : buf);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(httpError(413, 'payload too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
  });
}

function newSession(keyHash) {
  const now = Date.now();
  return {
    keyHash,
    frame: null,
    seq: 0,
    screenW: 0,
    screenH: 0,
    imageW: 0,
    imageH: 0,
    queue: [],
    hostSeen: now,
    created: now,
    waiters: new Set()
  };
}

/** 호스트 인증. 세션이 없으면 새로 만든다(키는 최초 호스트가 정함). */
function authHost(req, res, sid) {
  const ip = clientIp(req);
  if (isBlocked(ip)) { send(res, 429, 'too many auth failures'); return null; }
  if (!SID_RE.test(sid)) { send(res, 400, 'bad sid'); return null; }
  const key = String(req.headers['x-rc-key'] || '');
  if (!KEY_RE.test(key)) { send(res, 400, 'bad key format'); return null; }
  const kh = sha256(key);
  let s = sessions.get(sid);
  if (!s) {
    if (REGISTER_TOKEN) {
      const t = String(req.headers['x-rc-register'] || '');
      if (!safeEqual(sha256(t), sha256(REGISTER_TOKEN))) {
        recordFail(ip);
        send(res, 403, 'register token required');
        return null;
      }
    }
    s = newSession(kh);
    sessions.set(sid, s);
    log(`session created: ${sid} (host ${ip})`);
  } else if (!safeEqual(s.keyHash, kh)) {
    recordFail(ip);
    send(res, 403, 'forbidden');
    return null;
  }
  s.hostSeen = Date.now();
  return s;
}

/** 뷰어 인증. 세션이 존재하고 키가 일치해야 한다. */
function authViewer(req, res, sid) {
  const ip = clientIp(req);
  if (isBlocked(ip)) { send(res, 429, 'too many auth failures'); return null; }
  const key = String(req.headers['x-rc-key'] || '');
  const s = SID_RE.test(sid) ? sessions.get(sid) : undefined;
  if (!s || !KEY_RE.test(key) || !safeEqual(s.keyHash, sha256(key))) {
    recordFail(ip);
    send(res, 403, 'session not found or wrong key');
    return null;
  }
  return s;
}

function unit(n) {
  let v = Number(n);
  if (!Number.isFinite(v)) v = 0;
  if (v < 0) v = 0;
  if (v > 1) v = 1;
  return v.toFixed(5);
}

/** 뷰어 이벤트(JSON) -> 호스트 라인 프로토콜. 허용 목록 외에는 null. */
function toLine(ev) {
  if (!ev || typeof ev !== 'object') return null;
  switch (ev.t) {
    case 'm':
      return `M ${unit(ev.x)} ${unit(ev.y)}`;
    case 'd':
    case 'u': {
      if (ev.b !== 'L' && ev.b !== 'R' && ev.b !== 'M') return null;
      return `${ev.t === 'd' ? 'D' : 'U'} ${ev.b} ${unit(ev.x)} ${unit(ev.y)}`;
    }
    case 'w': {
      let d = Math.round(Number(ev.d));
      if (!Number.isFinite(d) || d === 0) return null;
      d = Math.max(-1200, Math.min(1200, d));
      return `W ${d} ${unit(ev.x)} ${unit(ev.y)}`;
    }
    case 'kd':
    case 'ku': {
      const k = Math.round(Number(ev.k));
      if (!(k >= 1 && k <= 254)) return null;
      return `${ev.t === 'kd' ? 'KD' : 'KU'} ${k}`;
    }
    default:
      return null;
  }
}

function enqueue(s, line) {
  const q = s.queue;
  // 연속된 마우스 이동은 마지막 것만 유지
  if (line.charCodeAt(0) === 77 /* M */ && q.length > 0 && q[q.length - 1].charCodeAt(0) === 77) {
    q[q.length - 1] = line;
    return true;
  }
  if (q.length >= MAX_QUEUE) return false; // 키 업 유실 방지를 위해 앞쪽을 버리지 않고 새 이벤트를 거부
  q.push(line);
  return true;
}

function drain(s) {
  if (s.queue.length === 0) return '';
  const out = s.queue.join('\n');
  s.queue = [];
  return out;
}

function sendFrame(res, s) {
  send(res, 200, s.frame, {
    'Content-Type': 'image/jpeg',
    'X-Frame-Seq': String(s.seq),
    'X-Screen-W': String(s.screenW),
    'X-Screen-H': String(s.screenH),
    'X-Image-W': String(s.imageW),
    'X-Image-H': String(s.imageH)
  });
}

function notifyWaiters(s) {
  for (const w of s.waiters) {
    if (w.after !== s.seq) {
      clearTimeout(w.timer);
      s.waiters.delete(w);
      sendFrame(w.res, s);
    }
  }
}

function hostOnline(s) {
  return Date.now() - s.hostSeen < HOST_ONLINE_MS;
}

async function handleApi(req, res, url) {
  const sid = url.searchParams.get('sid') || '';
  const route = `${req.method} ${url.pathname}`;

  switch (route) {
    case 'POST /api/host/frame': {
      const s = authHost(req, res, sid);
      if (!s) return;
      const body = (await readBody(req, MAX_FRAME_BYTES)).toString('latin1');
      const m = FRAME_RE.exec(body);
      if (!m) return send(res, 400, 'bad frame');
      const jpg = Buffer.from(m[5], 'base64');
      if (jpg.length < 4 || jpg[0] !== 0xff || jpg[1] !== 0xd8) return send(res, 400, 'not a jpeg');
      s.frame = jpg;
      s.seq += 1;
      s.screenW = parseInt(m[1], 10);
      s.screenH = parseInt(m[2], 10);
      s.imageW = parseInt(m[3], 10);
      s.imageH = parseInt(m[4], 10);
      notifyWaiters(s);
      return send(res, 200, drain(s));
    }

    case 'GET /api/host/poll': {
      const s = authHost(req, res, sid);
      if (!s) return;
      return send(res, 200, drain(s));
    }

    case 'GET /api/viewer/status': {
      const s = authViewer(req, res, sid);
      if (!s) return;
      return sendJson(res, 200, {
        hostOnline: hostOnline(s),
        seq: s.seq,
        screenW: s.screenW,
        screenH: s.screenH,
        imageW: s.imageW,
        imageH: s.imageH,
        queued: s.queue.length
      });
    }

    case 'GET /api/viewer/frame': {
      const s = authViewer(req, res, sid);
      if (!s) return;
      const after = parseInt(url.searchParams.get('after') || '0', 10) || 0;
      // seq가 다르면(새 프레임이거나 서버/세션 재시작) 즉시 전송
      if (s.frame && s.seq !== after) return sendFrame(res, s);
      if (s.waiters.size >= MAX_WAITERS_PER_SESSION) return send(res, 503, 'too many viewers');
      const w = { res, after, timer: null };
      w.timer = setTimeout(() => {
        s.waiters.delete(w);
        send(res, 204);
      }, LONG_POLL_MS);
      s.waiters.add(w);
      res.on('close', () => {
        if (s.waiters.has(w)) {
          clearTimeout(w.timer);
          s.waiters.delete(w);
        }
      });
      return;
    }

    case 'POST /api/viewer/input': {
      const s = authViewer(req, res, sid);
      if (!s) return;
      const raw = await readBody(req, MAX_INPUT_BYTES);
      let data;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch (e) {
        return send(res, 400, 'bad json');
      }
      const events = data && Array.isArray(data.events) ? data.events : null;
      if (!events || events.length > MAX_EVENTS_PER_REQUEST) return send(res, 400, 'bad events');
      let accepted = 0;
      for (const ev of events) {
        const line = toLine(ev);
        if (line === null) continue;
        if (!enqueue(s, line)) return sendJson(res, 503, { ok: false, error: 'queue full', accepted });
        accepted += 1;
      }
      return sendJson(res, 200, { ok: true, accepted, hostOnline: hostOnline(s) });
    }

    default:
      return send(res, 404, 'not found');
  }
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch (e) {
    return send(res, 400, 'bad path');
  }
  if (rel.indexOf('\0') !== -1) return send(res, 400, 'bad path');
  const file = path.resolve(VIEWER_DIR, '.' + rel);
  if (!file.startsWith(VIEWER_DIR + path.sep)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    send(res, 200, req.method === 'HEAD' ? Buffer.alloc(0) : data, {
      'Content-Type': type,
      'Content-Security-Policy': CSP,
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY'
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'method not allowed');
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (e) {
    if (e && e.status) {
      send(res, e.status, e.message, e.status === 413 ? { Connection: 'close' } : undefined);
      if (e.status === 413) res.on('finish', () => req.destroy());
    } else {
      console.error(e);
      send(res, 500, 'internal error');
    }
  }
});

// 오래된 세션 / 인증 실패 기록 정리
setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of sessions) {
    if (now - s.hostSeen > SESSION_IDLE_MS) {
      for (const w of s.waiters) {
        clearTimeout(w.timer);
        send(w.res, 204);
      }
      s.waiters.clear();
      sessions.delete(sid);
      log(`session expired: ${sid}`);
    }
  }
  for (const [ip, r] of authFails) {
    if ((r.until && r.until <= now) || (!r.until && now - r.first > AUTH_BLOCK_MS)) authFails.delete(ip);
  }
}, 60 * 1000).unref();

server.keepAliveTimeout = LONG_POLL_MS + 5000;
server.headersTimeout = LONG_POLL_MS + 10000;

server.listen(PORT, BIND, () => {
  log(`WelsonJS Remote relay listening on http://${BIND}:${PORT}`);
  if (REGISTER_TOKEN) log('RC_REGISTER_TOKEN is set: new sessions require X-RC-Register');
});

process.on('SIGINT', () => {
  log('shutting down');
  server.close();
  process.exit(0);
});
