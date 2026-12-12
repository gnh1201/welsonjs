// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Namhyeon Go, Catswords OSS and WelsonJS Contributors
// https://github.com/gnh1201/welsonjs
//
// Runs the real require() of app.js in Node.js with mocked host objects, a mocked
// WelsonJS.TranspilerService (Prepare/CollectExec/Dispose) and a mocked WScript.Shell Exec.
// Usage: node app-transpile-harness.js <JavaScript output of hello.pas> [path of app.js]
// The first file is what TranspilerServiceTests.exe writes (<scratch>/hello.js.out); run-tests.sh passes it.
const fs = require('fs');
const path = require('path');
if (!process.argv[2]) { console.error('usage: node app-transpile-harness.js <hello.js.out> [app.js]'); process.exit(2); }
const appPath = process.argv[3] || path.join(__dirname, '..', '..', '..', 'app.js');
const app = fs.readFileSync(appPath, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
function grab(name) { const a = app.indexOf('require.' + name + ' = function'); if (a < 0) throw new Error('missing ' + name); const b = app.indexOf('\n};\n', a); return app.substring(a, b + 4); }
const reqStart = app.indexOf('function require(pathname) {');
const reqEnd = app.indexOf('\nrequire.__Module__');
const helpers = ['_getTranspilerService', '_hasTranspiler', '_transpile', '_transpileError', '_getDirectoryName'];
let src = app.substring(reqStart, reqEnd) + '\nrequire.__Module__ = function() { this.exports = {}; };\nrequire._global = {};\n';
const sd = app.indexOf('function setupManagedDebug() {'); if (sd < 0) throw new Error('missing setupManagedDebug');
const setupSrc = app.substring(sd, app.indexOf('\n}\n', sd) + 3);
src += helpers.map(grab).join('\n') + '\n' + setupSrc + '\nsetupManagedDebug();\nreturn require;';
// The JavaScript output of hello.pas (TranspilerServiceTests.cs writes it); the CollectExec stand-in
// below returns it as the JavaScript of a successful run.
const pasOut = fs.readFileSync(process.argv[2], 'utf8');


const results = [];
function check(ok, name) { results.push((ok ? 'ok   ' : 'FAIL ') + name); }
function throws(fn) { try { fn(); return null; } catch (e) { return e.message; } }
function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function stream(text) { let pos = 0; return { get AtEndOfStream() { return pos >= text.length; }, Read(n) { const s = text.substr(pos, n); pos += n; return s; }, reads: () => pos, Close() { this.closed = true; } }; }

function setup(opts) {
  const logs = [], log = { prepare: [], collectExec: [], exec: [], disposed: [], debugCallbacks: [], debugLevels: [], prepareText: [] };
  const con = { log: (...a) => logs.push('log ' + a.join(' ')), warn: (...a) => { if (opts.brokenConsole) throw new Error('toISOString is not a function'); logs.push('warn ' + a.join(' ')); }, error: (...a) => logs.push('error ' + a.join(' ')) };
  const files = opts.files || {};
  const UseObject = (progId, fn) => fn({ FileExists: p => Object.keys(files).some(f => p === 'C:\\app\\' + f) });
  let token = 0;
  const timeoutMs = opts.timeout || 5000;
  const service = {
    Initialize: d => { if (opts.initFail) throw { description: 'init boom' }; return 1; }, ConfigErrors: '', HasExtension: e => ['.pas', '.foo'].indexOf(e.toLowerCase()) > -1,
    Prepare: (p, text) => {
      log.prepare.push(p); log.prepareText.push(text);
      if (opts.prepare) return opts.prepare(p);
      return { Success: true, ErrorMessage: '', Token: 't' + (++token), CommandLine: '"C:\\p2j\\pas2js.exe" -Tnodejs "' + p + '"', WorkingDirectory: 'C:\\app', TimeoutMilliseconds: timeoutMs, PollMilliseconds: 50, MaxOutputChars: opts.cap || 65536, IsTimedOut: elapsed => elapsed >= timeoutMs, IsRunning: exec => exec && exec.Status === 0 };
    },
    CollectExec: (t, exec, timedOut, startError) => {
      log.collectExec.push({ t, timedOut: !!timedOut, startError: startError || '', exec, stdinClosed: exec && exec.StdIn && exec.StdIn.closed, terminated: exec && exec.terminated, reads: exec && exec.StdOut && exec.StdOut.reads() });
      if (opts.collectExec) return opts.collectExec(t, exec, timedOut, startError);
      if (startError) return { Success: false, ErrorMessage: 'x: could not be started: ' + startError, Diagnostics: '' };
      if (timedOut) return { Success: false, ErrorMessage: 'x: did not finish within ' + (timeoutMs / 1000) + ' s and was stopped', Diagnostics: '' };
      const last = log.prepare[log.prepare.length - 1] || '';
      return { Success: true, JavaScript: /\.pas$/i.test(last) ? pasOut : 'exports.v = 7;', Module: /\.pas$/i.test(last) ? 'pas2js' : '', Transpiler: 'x', Diagnostics: '', ExitCode: 0 };
    },
    Dispose: t => { log.disposed.push(t); return true; }
  };
  const shell = {
    _cwd: 'C:\\start', get CurrentDirectory() { return this._cwd; }, set CurrentDirectory(v) { this._cwd = v; },
    Environment: () => (name => (opts.env || {})[name]),
    Exec: cmd => { log.exec.push({ cmd, cwd: shell._cwd }); return opts.exec(cmd); }
  };
  const CreateObject = function(progId) { if (progId === 'WScript.Shell') return shell; throw new Error('no ' + progId); };
  const olderManaged = { CreateObject: () => service, get DebugRequested() { throw { number: -2146827850, description: "Object doesn't support this property or method" }; } };   // no debug members
CreateObject.managed = opts.managed === null ? null : opts.olderManaged ? olderManaged : {
    CreateObject: () => service,
    DebugRequested: !!(opts.env && (opts.env.WELSONJS_MANAGED_DEBUG === '1' || String(opts.env.WELSONJS_MANAGED_DEBUG || '').toLowerCase() === 'true')),
    FormatDebugEvent: (source, level, message, data) => '[' + source + ':' + level + '] ' + message + (data ? ': ' + data : ''),
    SetDebugCallback: (f, level) => { log.debugCallbacks.push(f); log.debugLevels.push(level); }
  };
  const WScript = { Sleep: ms => { if (opts.sleepThrow) throw new Error('sleep boom'); sleep(ms); }, Arguments: { Named: { Exists: n => (opts.named || []).indexOf(n) > -1 } } };
  const req = new Function('console', 'UseObject', 'CreateObject', 'WScript', 'MANAGED_DEBUG', 'STRICT_INTEGRITY', src)(con, UseObject, CreateObject, WScript, opts.debugVar === undefined ? false : opts.debugVar, !!opts.strict);
  req._getCurrentScriptDirectory = () => 'C:\\app';
  req._scriptProviders = [];
  req._load = fn => (fn in files ? files[fn] : null);
  return { req, logs, log, shell };
}
function finished(out, err, code, opts) {
  opts = opts || {};
  let polls = opts.polls || 0;
  const e = {
    StdIn: stream(''), StdOut: stream(out), StdErr: stream(err), ExitCode: code, terminated: 0, _stopped: false,
    get Status() {
      if (this._stopped) return opts.status || 1;
      if (opts.stayRunning) return 0;
      return polls-- > 0 ? 0 : (opts.status || 1);
    },
    Terminate() {
      this.terminated++;
      if (opts.exitAfterTerminate) this._stopped = true;
      if (opts.terminateThrows) throw { description: 'Access is denied.' };
      if (!opts.stayRunning) this._stopped = true;
    }
  };
  finished.last = e;
  return e;
}

// 1. normal run: Exec in the working directory, stdin closed, CollectExec gets the Exec object
let s = setup({ files: { 'a.foo': 'src', 'HELLO.PAS': 'src' }, exec: () => finished('compiled', 'warn', 0, { polls: 3 }) });
let m = s.req('a.foo');
check(m.v === 7, 'module from CollectExec');
check(s.log.prepare[0] === 'a.foo', 'Prepare gets the relative path (the service resolves it): ' + s.log.prepare[0]);
check(s.log.exec.length === 1 && s.log.exec[0].cmd === '"C:\\p2j\\pas2js.exe" -Tnodejs "a.foo"' && s.log.exec[0].cwd === 'C:\\app' && s.shell.CurrentDirectory === 'C:\\start', 'Exec runs the plan command line in its working directory, cwd restored');
check(finished.last.StdIn.closed === true, 'stdin closed');
let c = s.log.collectExec[0];
check(c.t === 't1' && c.timedOut === false && c.startError === '' && c.exec === finished.last && c.stdinClosed === true, 'CollectExec gets token, Exec, not timed out: ' + JSON.stringify({ t: c.t, timedOut: c.timedOut, startError: c.startError }));
let hello = s.req('HELLO.PAS');
check(typeof hello.main === 'function' && typeof hello.pas === 'object', 'CollectExec module text is used as-is');
check(s.log.debugCallbacks.length === 0, 'no debug callback by default');

// 2. timeout: Terminate, pipes not read, CollectExec(timedOut=true), error thrown, not cached
let t0 = Date.now();
s = setup({ files: { 'slow.foo': 'src' }, timeout: 300, exec: () => finished('never read', '', 0, { polls: 1e9 }) });
let e2 = throws(() => s.req('slow.foo'));
let took = Date.now() - t0;
check(e2 && /did not finish within 0.3 s and was stopped/.test(e2) && took >= 290 && took < 2000, 'timeout throws after ' + took + ' ms: ' + e2);
check(finished.last.terminated === 1 && finished.last.StdOut.reads() === 0 && s.log.collectExec[0].timedOut === true && s.log.collectExec[0].startError === '', 'Terminate called, pipes not read, CollectExec timedOut');
check(!('slow.foo' in s.req._cache), 'timeout not cached');

// 3. Exec throws
s = setup({ files: { 'a.foo': 'src' }, exec: () => { throw { description: 'The system cannot find the file specified.' }; } });
let e3 = throws(() => s.req('a.foo'));
check(e3 && /could not be started: The system cannot find/.test(e3) && s.log.collectExec.length === 1 && s.log.collectExec[0].exec == null && /cannot find/.test(s.log.collectExec[0].startError), 'Exec failure goes to CollectExec and throws: ' + e3);

// 4. Prepare fails: nothing runs, no CollectExec
s = setup({ files: { 'a.foo': 'src' }, prepare: () => ({ Success: false, ErrorMessage: 'SHA-256 verification failed for C:\\p2j\\pas2js.exe', Token: '' }), exec: () => finished('', '', 0) });
let e4 = throws(() => s.req('a.foo'));
check(e4 && /SHA-256 verification failed/.test(e4) && s.log.exec.length === 0 && s.log.collectExec.length === 0 && !('a.foo' in s.req._cache), 'Prepare failure throws, nothing run');

// 5. CollectExec fails once: thrown, not cached, retried
let first = true;
s = setup({ files: { 'f.foo': 'src' }, collectExec: () => { if (first) { first = false; return { Success: false, ErrorMessage: 'pas2js failed (exit code 1)', Diagnostics: 'Error: x' }; } return { Success: true, JavaScript: 'exports.ok = 1;', Module: '' }; }, exec: () => finished('', '', 0) });
let e5 = throws(() => s.req('f.foo'));
check(e5 && /exit code 1/.test(e5) && !('f.foo' in s.req._cache) && s.req('f.foo').ok === 1 && s.log.prepare.length === 2, 'CollectExec failure thrown, not cached, retry prepares again');

// 6. WshFailed / exit is the service's job: JS still passes the Exec through
s = setup({ files: { 'a.foo': 'src' }, exec: () => finished('', '', 0, { status: 2 }), collectExec: (t, exec) => ({ Success: false, ErrorMessage: 'x: failed (WshScriptExec status ' + exec.Status + ')', Diagnostics: '' }) });
check(/status 2/.test(throws(() => s.req('a.foo'))), 'WshFailed reported by CollectExec');

// 7. global debug callback, registered once at startup (not by the transpiler service): env, /managed-debug, MANAGED_DEBUG
for (const o of [{ env: { WELSONJS_MANAGED_DEBUG: '1' } }, { env: { WELSONJS_MANAGED_DEBUG: 'TRUE' } }, { named: ['managed-debug'] }, { debugVar: true }]) {
  s = setup(Object.assign({ files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) }, o));
  check(s.log.debugCallbacks.length === 1 && typeof s.log.debugCallbacks[0] === 'function' && s.log.debugLevels[0] === 'debug', 'debug callback set at startup for ' + JSON.stringify(o));
  s.req('a.foo');
  check(s.log.debugCallbacks.length === 1, 'registered once, not again by the transpiler service');
}
s.log.debugCallbacks[0]('transpiler', 'info', 'hash verified', 'C:\\p2j\\pas2js.exe sha256=abc');
s.log.debugCallbacks[0]('managedobject', 'error', 'CreateObject failed', '');
s.log.debugCallbacks[0]('process', 'warn', 'Open failed', 'x');
check(s.logs.indexOf('log [transpiler:info] hash verified: C:\\p2j\\pas2js.exe sha256=abc') > -1 && s.logs.indexOf('warn [managedobject:error] CreateObject failed') > -1 && s.logs.indexOf('warn [process:warn] Open failed: x') > -1, 'debug events of every source printed: ' + s.logs.slice(-3).join(' / '));
s = setup({ debugVar: 'warn', files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.log.debugCallbacks.length === 1 && s.log.debugLevels[0] === 'warn', 'MANAGED_DEBUG = "warn" sets the lowest level');
s = setup({ env: { WELSONJS_MANAGED_DEBUG: '0' }, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
s.req('a.foo');
check(s.log.debugCallbacks.length === 0, 'WELSONJS_MANAGED_DEBUG=0 leaves it off');
s = setup({ managed: null, named: ['managed-debug'], exec: () => finished('', '', 0) });
check(s.log.debugCallbacks.length === 0 && s.logs.length === 0, 'no ManagedObject: no callback, no noise');
s = setup({ files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.log.debugCallbacks.length === 0, 'no debug callback by default');

// 7b. an older ManagedObject without the debug members (and a console that cannot work before the polyfills): nothing throws
s = setup({ olderManaged: true, brokenConsole: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.req('a.foo').v === 7 && s.logs.length === 0, 'older ManagedObject, debug off: app.js loads, nothing printed, no console call');
s = setup({ olderManaged: true, brokenConsole: true, debugVar: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.req('a.foo').v === 7, 'older ManagedObject, debug requested: no throw even though console.warn throws');
s = setup({ olderManaged: true, debugVar: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.req('a.foo').v === 7 && s.logs.some(l => /^warn This WelsonJS.ManagedObject has no debug callback/.test(l)), 'older ManagedObject, debug requested: one warning once the console works: ' + s.logs.join('|'));
s = setup({ olderManaged: true, named: ['managed-debug'], files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.log.debugCallbacks.length === 0 && s.req('a.foo').v === 7, '/managed-debug on an older ManagedObject: stays off, still works');

check(app.indexOf('\nsetupManagedDebug();') > app.indexOf('Date.prototype.toISOString = function') && app.indexOf('\nsetupManagedDebug();') === app.lastIndexOf('\nsetupManagedDebug();'), 'setupManagedDebug() is called once, after the Date.prototype.toISOString polyfill');

// 8. no ManagedObject
s = setup({ managed: null, exec: () => finished('', '', 0) });
check(s.req._hasTranspiler('.foo') === false, 'no ManagedObject: no transpiler');

// 9. absolute path is passed through; relative is not prefixed in JS
s = setup({ files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
s.req._transpile('D:\\src\\a.foo');
check(s.log.prepare[0] === 'D:\\src\\a.foo', 'absolute path kept: ' + s.log.prepare[0]);

// 10. review fixes: with STRICT_INTEGRITY the file is read once and Prepare gets that text; unregistered .pas is
// not whitelisted; an Initialize failure is reported once.
// This harness has no compiler and replaces require._load, so it does not run the integrity check of app.js
// itself, nor a swap of the file while a real compiler runs: it checks what app.js passes to Prepare.
s = setup({ strict: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
let loads = 0; const load0 = s.req._load; s.req._load = fn => { loads++; return load0(fn); };
check(s.req('a.foo').v === 7 && loads === 1, 'the file is read once (loads ' + loads + '), not again after the compiler ran');
check(s.log.prepareText.length === 1 && s.log.prepareText[0] === 'src' && s.log.prepare[0] === 'a.foo', 'Prepare gets the verified text: ' + JSON.stringify(s.log.prepareText));
s = setup({ strict: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
s.req._load = fn => 'src';
check(s.req('a.foo').v === 7 && s.log.prepareText[0] === 'src', 'STRICT_INTEGRITY: the text require._load returned is what Prepare gets');
s = setup({ strict: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
s.req._load = fn => null;
check(/not loaded/.test(throws(() => s.req('a.foo'))) && s.log.prepare.length === 0, 'a source require._load refuses (null, as a failed integrity check returns) is never prepared');
s = setup({ files: { 'x.pas.js': 'exports.k = 1;', 'x.pas': 'program x; begin end.' }, managed: null, exec: () => finished('', '', 0) });
check(s.req('x.pas').k === 1, 'unregistered .pas gets .js like any unknown suffix (no JS parse of Pascal source)');
s = setup({ initFail: true, files: { 'a.foo': 'src' }, exec: () => finished('', '', 0) });
check(s.req._hasTranspiler('.foo') === false && s.req._hasTranspiler('.foo') === false && s.logs.filter(l => /^warn WelsonJS.TranspilerService could not be initialized.*init boom/.test(l)).length === 1, 'Initialize failure: no transpiler, one warning: ' + s.logs.join(' | '));

// Terminate fails or the process stays running: CollectExec and Dispose are not called, the plan is kept
s = setup({ files: { 'slow.foo': 'src' }, timeout: 300, exec: () => finished('x', '', 0, { polls: 1e9, terminateThrows: true }) });
let eKeep = throws(() => s.req('slow.foo'));
check(eKeep && /could not be stopped: Access is denied/.test(eKeep) && s.log.collectExec.length === 0 && s.log.disposed.length === 0, 'Terminate failure keeps the plan (no CollectExec, no Dispose): ' + eKeep);
s = setup({ files: { 'slow.foo': 'src' }, timeout: 300, exec: () => finished('x', '', 0, { stayRunning: true }) });
let tKeep = Date.now();
eKeep = throws(() => s.req('slow.foo'));
check(eKeep && /is still running/.test(eKeep) && s.log.collectExec.length === 0 && s.log.disposed.length === 0 && (Date.now() - tKeep) >= 290, 'still running after Terminate keeps the plan: ' + eKeep + ' in ' + (Date.now() - tKeep) + ' ms');
s = setup({ files: { 'slow.foo': 'src' }, timeout: 300, exec: () => finished('x', '', 0, { polls: 1e9, terminateThrows: true, exitAfterTerminate: true }) });
eKeep = throws(() => s.req('slow.foo'));
check(eKeep && /did not finish within 0.3 s and was stopped/.test(eKeep) && s.log.collectExec.length === 1 && s.log.collectExec[0].timedOut === true && s.log.disposed.length === 0, 'Terminate throws but the process then exits: CollectExec runs: ' + eKeep);

// unexpected error after Prepare, before CollectExec: Dispose is called
s = setup({ files: { 'a.foo': 'src' }, sleepThrow: true, exec: () => finished('', '', 0, { polls: 3 }) });
let eDisp = throws(() => s.req('a.foo'));
check(eDisp && /sleep boom/.test(eDisp) && s.log.collectExec.length === 0 && s.log.disposed.length === 1 && s.log.disposed[0] === 't1', 'unexpected error after Prepare disposes the plan: ' + eDisp + ' disposed=' + JSON.stringify(s.log.disposed));

console.log(results.join('\n'));
process.exit(results.some(r => r.startsWith('FAIL')) ? 1 : 0);
