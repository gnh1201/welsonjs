// task-tests.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
//
// Tests of lib/task.js. ES3: runs on Node.js and on the WSH JScript engine.
//   node tests/modules/task-tests.js
//   cscript //nologo tests\modules\task-tests.js

var GLOBAL = this;
var IS_NODE = typeof process !== "undefined" && typeof WScript === "undefined";
function print(s) { if (IS_NODE) process.stdout.write(s + "\n"); else WScript.Echo(s); }
function readText(path) {
    if (IS_NODE) return require("fs").readFileSync(path, "utf8");
    var fso = new ActiveXObject("Scripting.FileSystemObject");   // the files are ASCII
    var f = fso.OpenTextFile(path, 1);
    var t = f.AtEndOfStream ? "" : f.ReadAll();
    f.Close();
    return t;
}
function repoPath(rel) {
    if (IS_NODE) return require("path").join(__dirname, "..", "..", rel);
    var fso = new ActiveXObject("Scripting.FileSystemObject");
    var dir = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)));
    return dir + "\\" + rel.replace(/\//g, "\\");
}
function loadLib(rel, fakeRequire) {
    var module = { exports: {} };
    var f = new Function("global", "exports", "require", "module", readText(repoPath(rel)) + "\nreturn module.exports;");
    return f(GLOBAL, module.exports, fakeRequire || function(name) { throw new Error("unexpected require(" + name + ")"); }, module);
}
var passed = 0, failed = 0;
function check(ok, name) { if (ok) passed++; else { failed++; print("FAIL " + name); } }
function eq(actual, expected, name) { check(actual === expected, name + " (got " + actual + ", expected " + expected + ")"); }
var T = loadLib("lib/task.js");

// a fake clock: wait() moves the time forward
var clock = { t: 1000, slept: 0 };
function fakeNow() { return clock.t; }
function fakeSleep(ms) { clock.t += ms; clock.slept += ms; }
function queue() { return T.createTaskQueue({ now: fakeNow, sleep: fakeSleep }); }

// --- tasks and queues ------------------------------------------------------------
var log = [];
var q = queue();
T.putTask(q, T.createTask(function(task, a, b, c) { log.push("1:" + (a + b + c) + ":" + (this === task)); }, [1, 2, 3]))
    .then(T.createTask(function(task, a, b, c) { log.push("2:" + (a + b + c) + "@" + clock.t); }, [4, 5, 6]), 200)
    .then(T.createTask(function(task, a, b, c) { T.stop(); log.push("3:" + (a + b + c)); }, [7, 8, 9]));
var start = clock.t;
q.run();
eq(log.join(","), "1:6:true,2:15@" + (start + 200) + ",3:24", "a chain runs in order, with the delay, and TASK.stop() stops the running queue");
eq(q.running, false, "run() returned");

log = [];
q = queue();
var second = T.createTask(function() { log.push("second"); });
q.put(T.createTask(function() { log.push("first"); })).then(second);
second.cancel();
q.run(true);
eq(log.join(","), "first", "a next task cancelled before it was queued does not run");

log = [];
q = queue();
q.put(T.createTask(function() { log.push("t1"); })).then(T.createTask(function() { log.push("t2"); }));
q.run(true);
q.then(T.createTask(function() { log.push("t3"); }));
q.run(true);
eq(log.join(","), "t1,t2,t3", "then() after a finished chain starts a new one");

log = [];
q = queue();
var tb = T.createTask(function() { log.push("b"); });
q.put(T.createTask(function() { log.push("a"); })).then(tb);
tb.cancel();
q.run(true);
q.then(T.createTask(function() { log.push("c"); }));
q.run(true);
eq(log.join(","), "a,c", "then() after a chain whose next task was cancelled starts a new one");

log = [];
q = queue();
var ta = T.createTask(function() { log.push("a"); });
q.put(ta).then(T.createTask(function() { log.push("b"); }));
ta.cancel();
q.run(true);
q.then(T.createTask(function() { log.push("c"); }));
q.run(true);
eq(log.join(","), "c", "then() after a chain whose first task was cancelled starts a new one");

log = [];
q = queue();
q.put(T.createTask(function() { log.push("a"); q.then(T.createTask(function() { log.push("b"); })); }));
q.run(true);
eq(log.join(","), "a,b", "then() inside the running last task of a chain runs after it");

log = [];
q = queue();
var inner = T.createTask(function() { log.push("inner"); });
q.put(inner, 10);
q.put(T.createTask(function() {
    log.push("a");
    clock.t += 10;
    q.next();   // a nested run inside a running task: inner is due now
    q.then(T.createTask(function() { log.push("b"); }));
})).then(T.createTask(function() { log.push("c"); }));
q.run(true);
eq(log.join(","), "a,inner,c,b", "then() after a nested next() still appends to the chain of the running task");

log = [];
q = queue();
inner = T.createTask(function() { log.push("inner"); q.then(T.createTask(function() { log.push("x"); })); });
q.put(inner, 10);
q.put(T.createTask(function() { log.push("a"); clock.t += 10; q.next(); })).then(T.createTask(function() { log.push("c"); }));
q.run(true);
eq(log.join(","), "a,inner,c,x", "then() inside a nested task appends to the chain of the outer task");

log = [];
q = queue();
q.put(T.createTask(function() { log.push("a"); }), 0).then(T.createTask(function() { log.push("b"); }), 10).then(T.createTask(function() { log.push("c"); }));
q.next();   // a ran and b is queued; c follows b
q.then(T.createTask(function() { log.push("x"); }));
q.run(true);
eq(log.join(","), "a,b,c,x", "then() while a chain runs appends to its end, not to its queued task");

log = [];
q = queue();
q.put(T.createTask(function() { log.push(0); }));
for (var c = 1; c <= 1200; c++) q.then(T.createTask((function(c) { return function() { log.push(c); }; })(c)));
q.run(true);
var inOrder = log.length === 1201;
for (c = 0; inOrder && c < log.length; c++) inOrder = log[c] === c;
eq(inOrder, true, "a chain of 1201 tasks runs in order");

q = queue();
var walks = 0, chainHead0 = q.chainHead;
q.chainHead = function(t) { walks++; return chainHead0.call(this, t); };
log = [];
q.put(T.createTask(function() { log.push(0); }));
for (c = 1; c <= 100; c++) q.then(T.createTask((function(c) { return function() { log.push(c); }; })(c)));
eq(walks, 1, "building a chain walks it once, not at every then()");
eq(q.size(), 1, "the chain is one queued task with the rest linked after it");
q.run(true);
inOrder = log.length === 101;
for (c = 0; inOrder && c < log.length; c++) inOrder = log[c] === c;
eq(inOrder, true, "the chain built with one walk runs in order");

log = [];
q = queue();
q.put(T.createTask(function() { q.then(T.createTask(function() { log.push("b"); })); throw new Error("expected by the test"); }));
q.run(true);
q.then(T.createTask(function() { log.push("c"); }));
q.run(true);
eq(log.join(","), "b,c", "a task appended while the running task threw still runs, and a later then() follows it");

log = [];
q = queue();
q.put(T.createTask(function() {
    log.push("t1");
    q.then(T.createTask(function() { log.push("t3"); }));
    throw new Error("expected by the test");
})).then(T.createTask(function() { log.push("t2"); }));
q.run(true);
eq(log.join(","), "t1,t3", "a task appended while its chain's running task threw still runs (the rest of the chain does not)");

log = [];
q = queue();
var handler = T.createTask(function() { log.push("handler"); });
var failing = T.createTask(function() { q.then(handler); throw new Error("expected by the test"); });
failing.setFailTask(handler);
q.put(failing);
q.run(true);
eq(log.join(","), "handler", "a fail task that was also appended while the task ran runs once");

log = [];
q = queue();
handler = T.createTask(function() { log.push("handler"); });
q.put(handler, 1000);   // already waiting
failing = T.createTask(function() { q.then(handler); throw new Error("expected by the test"); });
failing.setFailTask(handler);
q.put(failing);
q.run(true);
eq(log.join(","), "handler", "a fail task that was already queued and appended runs once");
q = queue();
var twice = T.createTask(function() { log.push("t"); });
log = [];
q.put(twice); q.put(twice);
q.run(true);
eq(log.join(","), "t", "a task put twice before it runs runs once");

q = queue();
log = [];
var start = clock.t;
var late = T.createTask(function() { log.push(clock.t - start); });
q.put(late, 5000);
clock.t += 1000;
q.put(late, 0);       // earlier: it moves up
q.run(true);
eq(log.join(","), "1000", "a waiting task put again for an earlier time runs at that time");
q = queue();
log = [];
start = clock.t;
late = T.createTask(function() { log.push(clock.t - start); });
q.put(late, 5000);
clock.t += 1000;
q.put(late, 5000);    // later: it keeps its time
q.run(true);
eq(log.join(","), "5000", "a waiting task put again for a later time keeps its time");

q = queue();
log = [];
start = clock.t;
late = T.createTask(function() { log.push(clock.t - start); });
q.put(late, 5000);
clock.t += 1000;
T.putTask(q, late, "0");   // a string delay, as for a task that is not waiting
q.run(true);
eq(log.join(","), "1000", "a string delay is compared as a number: " + log.join(","));

q = queue();
var runningAfterInner = null;
q.put(T.createTask(function() { q.run(true); runningAfterInner = q.running; }));
q.run(true);
eq(runningAfterInner === true && q.running === false, true, "a run inside a task leaves running true for the outer run");
var idleWaits = [];
q = T.createTaskQueue({ now: fakeNow, sleep: function(ms) { idleWaits.push(ms); q.stop(); }, idleSleep: 25 });
q.run();
eq(idleWaits.join(","), "25", "idleSleep is the wait when nothing is waiting");
idleWaits = [];
q = T.createTaskQueue({ now: fakeNow, sleep: function(ms) { idleWaits.push(ms); if (idleWaits.length > 1) q.stop(); }, idleSleep: 0, maxSleep: 50 });
q.run();
q = T.createTaskQueue({ now: fakeNow, sleep: function(ms) { idleWaits.push(ms); q.stop(); }, idleSleep: 5000, maxSleep: 50 });
q.run();
eq(idleWaits.join(","), "1,1,50", "idleSleep is kept between 1 and maxSleep");

var idles = 0;
q = T.createTaskQueue({ now: fakeNow, sleep: function(ms) { if (++idles > 3) q.stop(); } });
q.put(T.createTask(function() { q.stop(); q.run(true); }));
q.run();   // no untilEmpty: only a stop ends it, else it waits idle
eq(idles, 0, "a stop asked before a run inside a task also ends the outer run (idle waits: " + idles + ")");
q = queue();
q.put(T.createTask(function() {}));
eq(q.willRun(q.queue[0]) === true && q.willRun(T.createTask(function() {})) === false, true, "willRun() returns true or false");

log = [];
q = queue();
q.put(T.createTask(function() { log.push("b"); }), 50);
q.put(T.createTask(function() { log.push("a"); }), 10);
q.put(T.createTask(function() { log.push("c"); }), 50);
q.run(true);
eq(log.join(""), "abc", "tasks run by due time; equal times in the order they were put");
eq(q.isEmpty(), true, "run(true) returns when the queue is empty");

q = queue();
q.put(T.createTask(function() { return 42; }));
eq(q.next(), 42, "next() returns the result of the task");
eq(q.next(), null, "next() returns null when no task is due");
q.put(T.createTask(function() {}), 100);
eq(q.next(), null, "next() does not run a task before its time");
eq(q.timeToNext(), 100, "timeToNext()");
eq(q.size(), 1, "size()");

var p = T.createTask(function(task, x) { return x; }, 7);
eq(p.params.length === 1 && p.params[0] === 7, true, "params that are not an array become one argument");

// --- failures ---------------------------------------------------------------------
log = [];
q = queue();
var failTask = T.createTask(function() { log.push("fail handler"); });
q.put(T.createTask(function() { throw new Error("boom"); }, [], failTask).setNextTask(T.createTask(function() { log.push("not next"); })));
var G = IS_NODE ? global : GLOBAL;
var savedConsole = G.console;
G.console = { error: function(m) { log.push("error:" + m); }, log: function() {} };
q.run(true);
G.console = savedConsole;
eq(log.join("|"), "error:Task exception: boom|fail handler", "a failing task runs its fail task, not its next task");

var threw = false;
try { T.putTask({}, p); } catch (e) { threw = e instanceof TypeError; }
check(threw, "putTask() with something else than a queue throws a TypeError");
threw = false;
try { T.createTask("x"); } catch (e2) { threw = e2 instanceof TypeError; }
check(threw, "createTask() without a function throws a TypeError");

// --- cancel --------------------------------------------------------------------------
log = [];
q = queue();
var c = T.createTask(function() { log.push("cancelled ran"); });
q.put(c, 10);
q.put(T.createTask(function() { log.push("kept"); }), 20);
c.cancel();
eq(q.size(), 1, "a cancelled task is not counted");
q.run(true);
eq(log.join(","), "kept", "a cancelled task does not run");

// --- timers (shared queue) -------------------------------------------------------------
var Q = T.__taskQueue__;
Q.now = fakeNow;
Q.sleep = fakeSleep;
log = [];
start = clock.t;
var id1 = T.setTimeout(function(a, b) { log.push("timeout " + a + b + " @" + (clock.t - start)); }, 100, "x", "y");
var id2 = T.setTimeout(function() { log.push("cleared timeout"); }, 50);
var ticks = 0;
var iv = T.setInterval(function(tag) {
    ticks++;
    log.push(tag + ticks + " @" + (clock.t - start));
    if (ticks === 3) T.clearInterval(iv);
}, 40, "tick");
check(typeof id1 === "number" && id1 !== id2 && id2 !== iv, "timers return distinct numeric ids");
T.clearTimeout(id2);
T.clearTimeout(12345);   // unknown id: nothing happens
T.run();
eq(log.join(", "), "tick1 @40, tick2 @80, timeout xy @100, tick3 @120", "setTimeout with arguments, setInterval until clearInterval");
eq(Q.isEmpty(), true, "TASK.run() returns when no timer is left");

log = [];
var self = T.setInterval(function() { log.push("i"); T.clearTimeout(self); }, 10);
T.run();
eq(log.join(""), "i", "clearTimeout() also clears an interval, from inside its callback");

log = [];
var thrower = T.setInterval(function() {
    log.push("t");
    if (log.length === 3) T.clearInterval(thrower);
    throw new Error("expected by the test");
}, 10);
T.run();
eq(log.join(""), "ttt", "an interval keeps running after its callback throws");

log = [];
T.setTimeout(function() { log.push("zero"); });
T.setTimeout(function() { log.push("neg"); }, -5);
T.run();
eq(log.join(","), "zero,neg", "missing and negative delays are 0");

threw = false;
try { T.setTimeout("code", 10); } catch (e3) { threw = e3 instanceof TypeError; }
check(threw, "setTimeout() with a string throws a TypeError (no eval)");

log = [];
T.setTimeout(function() { log.push("outer"); T.setTimeout(function() { log.push("inner"); }, 10); }, 10);
T.run();
eq(log.join(","), "outer,inner", "a timer set from a timer runs in the same run()");

// --- real clock, short delays ------------------------------------------------------------
var real = T.createTaskQueue();
var t0 = new Date().getTime(), at = 0;
real.put(T.createTask(function() { at = new Date().getTime() - t0; }), 30);
real.run(true);
check(at >= 25 && at < 1000, "real clock: a 30 ms task runs after about 30 ms (" + at + ")");

print(passed + " passed, " + failed + " failed");
if (IS_NODE) process.exitCode = failed ? 1 : 0; else WScript.Quit(failed ? 1 : 0);
