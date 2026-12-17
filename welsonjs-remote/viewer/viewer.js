/*
 * WelsonJS Remote - browser viewer
 * 화면: /api/viewer/frame 롱폴링으로 JPEG 수신
 * 입력: 포인터/휠/키보드 이벤트를 모아 30ms마다 /api/viewer/input 으로 전송
 */
(function () {
  'use strict';

  var FLUSH_MS = 30;
  var STATUS_MS = 2000;
  var WHEEL_STEP_PX = 100;
  var MAX_BATCH = 200;
  var MAX_PENDING = 2000;
  var BUTTONS = { 0: 'L', 1: 'M', 2: 'R' };

  // KeyboardEvent.code -> Windows virtual-key code.
  // keyCode 대신 code를 쓰는 이유: 한글 IME 상태에서 keyCode가 229로 오고, 브라우저마다 일부 값이 다름.
  var CODE_TO_VK = (function () {
    var m = {
      Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13,
      ShiftLeft: 160, ShiftRight: 161, ControlLeft: 162, ControlRight: 163, AltLeft: 164, AltRight: 165,
      Pause: 19, CapsLock: 20, Lang1: 21, Lang2: 25, Escape: 27, Space: 32,
      PageUp: 33, PageDown: 34, End: 35, Home: 36,
      ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
      PrintScreen: 44, Insert: 45, Delete: 46,
      MetaLeft: 91, OSLeft: 91, MetaRight: 92, OSRight: 92, ContextMenu: 93,
      NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109, NumpadDecimal: 110, NumpadDivide: 111,
      NumLock: 144, ScrollLock: 145,
      Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192,
      BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222, IntlBackslash: 226
    };
    var i;
    for (i = 0; i < 26; i++) m['Key' + String.fromCharCode(65 + i)] = 65 + i;
    for (i = 0; i < 10; i++) {
      m['Digit' + i] = 48 + i;
      m['Numpad' + i] = 96 + i;
    }
    for (i = 1; i <= 24; i++) m['F' + i] = 111 + i;
    return m;
  })();

  function byId(id) {
    return document.getElementById(id);
  }

  var el = {
    connectPanel: byId('connect-panel'),
    form: byId('connect-form'),
    sid: byId('sid'),
    key: byId('key'),
    btnConnect: byId('btn-connect'),
    connectError: byId('connect-error'),
    viewerPanel: byId('viewer-panel'),
    hostState: byId('host-state'),
    info: byId('info'),
    control: byId('control'),
    combo: byId('combo'),
    btnFullscreen: byId('btn-fullscreen'),
    btnDisconnect: byId('btn-disconnect'),
    stage: byId('stage'),
    screen: byId('screen'),
    placeholder: byId('placeholder')
  };

  var state = {
    sid: '',
    key: '',
    running: false,
    seq: 0,
    frameCount: 0,
    fpsMark: 0,
    fps: 0,
    screenW: 0,
    screenH: 0,
    imageW: 0,
    imageH: 0,
    hostOnline: false,
    queue: [],
    pendingMove: null,
    sending: false,
    keys: new Set(),
    buttons: new Set(),
    lastPos: { x: 0.5, y: 0.5 },
    wheelAcc: 0,
    objectUrl: null,
    abort: null,
    flushTimer: null,
    statusTimer: null
  };

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function storageGet(k) {
    try { return window.localStorage.getItem(k); } catch (e) { return null; }
  }

  function storageSet(k, v) {
    try { window.localStorage.setItem(k, v); } catch (e) { /* 저장 불가 환경 무시 */ }
  }

  function api(path, opts) {
    var o = opts || {};
    var headers = Object.assign({ 'X-RC-Key': state.key }, o.headers || {});
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    return fetch(path + sep + 'sid=' + encodeURIComponent(state.sid), Object.assign({}, o, {
      headers: headers,
      cache: 'no-store',
      credentials: 'omit'
    }));
  }

  function showError(msg) {
    el.connectError.textContent = msg;
    el.connectError.hidden = !msg;
  }

  /* ---------------- 연결 ---------------- */

  async function connect(sid, key) {
    state.sid = sid;
    state.key = key;
    var r = await api('/api/viewer/status');
    if (r.status === 429) throw new Error('인증 실패가 많아 이 IP가 잠시 차단되었습니다. 10분 후 다시 시도하세요.');
    if (r.status === 403) throw new Error('세션이 없거나 키가 틀렸습니다. 호스트가 먼저 중계 서버에 접속해 있어야 합니다.');
    if (!r.ok) throw new Error('서버 오류 (HTTP ' + r.status + ')');
    applyStatus(await r.json());

    state.running = true;
    state.seq = 0;
    state.frameCount = 0;
    state.fpsMark = performance.now();
    state.queue = [];
    state.pendingMove = null;
    state.keys.clear();
    state.buttons.clear();
    el.connectPanel.hidden = true;
    el.viewerPanel.hidden = false;
    el.placeholder.hidden = false;
    el.placeholder.textContent = '화면 대기 중…';
    storageSet('rc.sid', sid);

    state.flushTimer = setInterval(flush, FLUSH_MS);
    state.statusTimer = setInterval(pollStatus, STATUS_MS);
    frameLoop();
    el.stage.focus({ preventScroll: true });
  }

  function disconnect(message) {
    if (!state.running) return;
    releaseAll();
    flushFinal();
    state.running = false;
    if (state.abort) state.abort.abort();
    clearInterval(state.flushTimer);
    clearInterval(state.statusTimer);
    if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
    el.screen.removeAttribute('src');
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
    state.key = '';
    el.viewerPanel.hidden = true;
    el.connectPanel.hidden = false;
    showError(message || '');
  }

  /* ---------------- 화면 수신 ---------------- */

  async function frameLoop() {
    while (state.running) {
      var ctrl = new AbortController();
      var r;
      state.abort = ctrl;
      try {
        r = await api('/api/viewer/frame?after=' + state.seq, { signal: ctrl.signal });
      } catch (e) {
        if (!state.running) return;
        await sleep(1000);
        continue;
      }
      if (!state.running) return;

      if (r.status === 200) {
        var blob;
        try {
          blob = await r.blob();
        } catch (e2) {
          continue;
        }
        state.seq = parseInt(r.headers.get('X-Frame-Seq') || '0', 10) || 0;
        state.screenW = parseInt(r.headers.get('X-Screen-W') || '0', 10) || 0;
        state.screenH = parseInt(r.headers.get('X-Screen-H') || '0', 10) || 0;
        state.imageW = parseInt(r.headers.get('X-Image-W') || '0', 10) || 0;
        state.imageH = parseInt(r.headers.get('X-Image-H') || '0', 10) || 0;
        showFrame(blob);
        state.frameCount += 1;
      } else if (r.status === 204) {
        continue;
      } else if (r.status === 403 || r.status === 429) {
        disconnect('인증이 거부되었습니다 (HTTP ' + r.status + '). 호스트 세션이 만료되었을 수 있습니다.');
        return;
      } else {
        await sleep(1000);
      }
    }
  }

  function showFrame(blob) {
    var url = URL.createObjectURL(blob);
    var old = state.objectUrl;
    state.objectUrl = url;
    el.screen.src = url;
    el.placeholder.hidden = true;
    var done = function () {
      if (old) URL.revokeObjectURL(old);
    };
    if (el.screen.decode) {
      el.screen.decode().then(done, done);
    } else {
      setTimeout(done, 1000);
    }
  }

  async function pollStatus() {
    if (!state.running) return;
    try {
      var r = await api('/api/viewer/status');
      if (r.ok) {
        applyStatus(await r.json());
      } else if (r.status === 403) {
        disconnect('세션이 만료되었습니다. 호스트가 다시 접속하면 재연결하세요.');
        return;
      }
    } catch (e) {
      applyStatus({ hostOnline: false });
    }
    var now = performance.now();
    state.fps = state.frameCount * 1000 / Math.max(1, now - state.fpsMark);
    state.frameCount = 0;
    state.fpsMark = now;
    renderInfo();
  }

  function applyStatus(s) {
    state.hostOnline = !!s.hostOnline;
    el.hostState.textContent = state.hostOnline ? '호스트 온라인' : '호스트 오프라인';
    el.hostState.className = 'badge ' + (state.hostOnline ? 'on' : 'off');
    if (!state.hostOnline && !state.objectUrl) {
      el.placeholder.textContent = '호스트 응답 없음';
    }
  }

  function renderInfo() {
    if (!state.screenW) {
      el.info.textContent = '';
      return;
    }
    el.info.textContent = state.screenW + '×' + state.screenH +
      (state.imageW !== state.screenW ? ' → ' + state.imageW + '×' + state.imageH : '') +
      ' · ' + state.fps.toFixed(1) + ' fps';
  }

  /* ---------------- 입력 ---------------- */

  function canControl() {
    return state.running && el.control.checked && state.imageW > 0;
  }

  function norm(e) {
    var r = el.screen.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    var p = {
      x: clamp01((e.clientX - r.left) / r.width),
      y: clamp01((e.clientY - r.top) / r.height)
    };
    state.lastPos = p;
    return p;
  }

  function push(ev) {
    if (state.pendingMove) {
      state.queue.push(state.pendingMove);
      state.pendingMove = null;
    }
    if (state.queue.length >= MAX_PENDING) {
      // 이동 이벤트부터 버린다 (키/버튼 업 유실 방지)
      state.queue = state.queue.filter(function (q) { return q.t !== 'm'; });
    }
    state.queue.push(ev);
  }

  function keyToVk(e) {
    var vk = CODE_TO_VK[e.code];
    if (vk) return vk;
    var k = e.keyCode;
    if (k && k !== 229 && k >= 1 && k <= 254) return k;
    return 0;
  }

  function releaseAll() {
    state.keys.forEach(function (k) { push({ t: 'ku', k: k }); });
    state.keys.clear();
    state.buttons.forEach(function (b) {
      push({ t: 'u', b: b, x: state.lastPos.x, y: state.lastPos.y });
    });
    state.buttons.clear();
  }

  async function flush() {
    if (state.pendingMove) {
      state.queue.push(state.pendingMove);
      state.pendingMove = null;
    }
    if (!state.running || state.sending || state.queue.length === 0) return;
    var batch = state.queue.splice(0, MAX_BATCH);
    state.sending = true;
    try {
      var r = await api('/api/viewer/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: batch })
      });
      if (r.status === 403 || r.status === 429) {
        state.sending = false;
        disconnect('인증이 거부되었습니다 (HTTP ' + r.status + ').');
        return;
      }
      if (r.status === 503) {
        // 서버 큐가 가득 참: 호스트가 처리 중이거나 오프라인
        state.queue = batch.filter(function (q) { return q.t !== 'm'; }).concat(state.queue);
      }
    } catch (e) {
      // 네트워크 오류: 순서를 유지한 채 다시 시도
      state.queue = batch.concat(state.queue);
    } finally {
      state.sending = false;
    }
  }

  // 연결 해제 직전: 남은 이벤트(특히 키 업)를 keepalive로 한 번에 전송
  function flushFinal() {
    if (state.pendingMove) {
      state.queue.push(state.pendingMove);
      state.pendingMove = null;
    }
    if (state.queue.length === 0) return;
    var batch = state.queue.splice(0, MAX_BATCH);
    state.queue = [];
    api('/api/viewer/input', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch })
    }).catch(function () {});
  }

  el.screen.addEventListener('pointermove', function (e) {
    if (!canControl()) return;
    var p = norm(e);
    if (p) state.pendingMove = { t: 'm', x: p.x, y: p.y };
  });

  el.screen.addEventListener('pointerdown', function (e) {
    if (!canControl()) return;
    var b = BUTTONS[e.button];
    if (!b) return;
    e.preventDefault();
    el.stage.focus({ preventScroll: true });
    var p = norm(e);
    if (!p) return;
    push({ t: 'd', b: b, x: p.x, y: p.y });
    state.buttons.add(b);
    try { el.screen.setPointerCapture(e.pointerId); } catch (err) { /* 무시 */ }
  });

  el.screen.addEventListener('pointerup', function (e) {
    var b = BUTTONS[e.button];
    if (!b || !state.buttons.has(b)) return;
    e.preventDefault();
    var p = norm(e) || state.lastPos;
    push({ t: 'u', b: b, x: p.x, y: p.y });
    state.buttons.delete(b);
  });

  el.screen.addEventListener('pointercancel', function () {
    var p = state.lastPos;
    state.buttons.forEach(function (b) { push({ t: 'u', b: b, x: p.x, y: p.y }); });
    state.buttons.clear();
  });

  el.screen.addEventListener('wheel', function (e) {
    if (!canControl()) return;
    e.preventDefault();
    var dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 40;
    else if (e.deltaMode === 2) dy *= 800;
    state.wheelAcc += dy;
    var p = norm(e);
    if (!p) return;
    while (Math.abs(state.wheelAcc) >= WHEEL_STEP_PX) {
      var dir = state.wheelAcc > 0 ? 1 : -1;
      state.wheelAcc -= dir * WHEEL_STEP_PX;
      // 브라우저 deltaY > 0 = 아래로 스크롤, Windows WHEEL delta > 0 = 위로
      push({ t: 'w', d: -dir * 120, x: p.x, y: p.y });
    }
  }, { passive: false });

  el.screen.addEventListener('dragstart', function (e) { e.preventDefault(); });
  el.stage.addEventListener('contextmenu', function (e) {
    if (state.running) e.preventDefault();
  });

  el.stage.addEventListener('keydown', function (e) {
    if (!canControl()) return;
    var vk = keyToVk(e);
    if (!vk) return;
    e.preventDefault();
    e.stopPropagation();
    push({ t: 'kd', k: vk });
    state.keys.add(vk);
  });

  el.stage.addEventListener('keyup', function (e) {
    if (!state.running) return;
    var vk = keyToVk(e);
    if (!vk || !state.keys.has(vk)) return;
    e.preventDefault();
    e.stopPropagation();
    push({ t: 'ku', k: vk });
    state.keys.delete(vk);
  });

  // 포커스를 잃으면 눌린 키/버튼을 모두 떼서 원격에 키가 눌린 채 남지 않게 함
  el.stage.addEventListener('blur', releaseAll);
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) releaseAll();
  });

  el.control.addEventListener('change', function () {
    if (!el.control.checked) releaseAll();
    el.stage.focus({ preventScroll: true });
  });

  el.combo.addEventListener('change', function () {
    var v = el.combo.value;
    el.combo.value = '';
    el.stage.focus({ preventScroll: true });
    if (!v || !canControl()) return;
    var ks = v.split(',').map(Number).filter(function (k) { return k >= 1 && k <= 254; });
    ks.forEach(function (k) { push({ t: 'kd', k: k }); });
    ks.slice().reverse().forEach(function (k) { push({ t: 'ku', k: k }); });
  });

  el.btnFullscreen.addEventListener('click', async function () {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(function () {});
      return;
    }
    try {
      await el.stage.requestFullscreen();
      // Keyboard Lock API(Chromium 계열, 전체화면에서만): Esc/Alt+Tab 등도 원격으로 전달
      if (navigator.keyboard && navigator.keyboard.lock) {
        await navigator.keyboard.lock();
      }
    } catch (e) { /* 미지원 브라우저 */ }
    el.stage.focus({ preventScroll: true });
  });

  document.addEventListener('fullscreenchange', function () {
    if (!document.fullscreenElement && navigator.keyboard && navigator.keyboard.unlock) {
      navigator.keyboard.unlock();
    }
  });

  el.btnDisconnect.addEventListener('click', function () {
    disconnect('');
  });

  window.addEventListener('pagehide', function () {
    if (state.running) {
      releaseAll();
      flushFinal();
    }
  });

  /* ---------------- 접속 폼 ---------------- */

  el.sid.value = storageGet('rc.sid') || '';
  if (el.sid.value) el.key.focus();
  else el.sid.focus();

  el.form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var sid = el.sid.value.trim();
    var key = el.key.value;
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(sid)) {
      showError('세션 ID는 영문/숫자/_/- 3~64자입니다.');
      return;
    }
    if (!/^[\x21-\x7e]{8,256}$/.test(key)) {
      showError('세션 키는 공백 없는 ASCII 8자 이상입니다.');
      return;
    }
    showError('');
    el.btnConnect.disabled = true;
    try {
      await connect(sid, key);
      el.key.value = '';
    } catch (err) {
      state.key = '';
      showError(err && err.message ? err.message : String(err));
    } finally {
      el.btnConnect.disabled = false;
    }
  });
})();
