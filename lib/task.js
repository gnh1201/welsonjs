// task.js
// Copyright 2019-2026, Namhyeon Go <gnh1201@catswords.re.kr> and the WelsonJS contributors.
// SPDX-License-Identifier: GPL-3.0-or-later
// https://github.com/gnh1201/welsonjs
// 
// Task API (Time-sharing based `async`, `setTimeout`, `setInterval`, implementation in WSH.js)
//
// Task queues:
//   var TASK = require("lib/task");
//   var queue = TASK.createTaskQueue();
//   TASK.putTask(queue, TASK.createTask(function(task, a, b, c) { console.log(a + b + c); }, [1, 2, 3]))
//       .then(TASK.createTask(function(task, a, b, c) { console.log(a + b + c); }, [4, 5, 6]), 200)   // 200 ms later
//       .then(TASK.createTask(function(task, a, b, c) { TASK.stop(); console.log(a + b + c); }, [7, 8, 9]));
//   queue.run();          // runs until TASK.stop() (or queue.stop()); queue.run(true) also stops when empty
//
// Timers, as in a browser (on a shared queue):
//   var id = TASK.setTimeout(function(name) { console.log("hello " + name); }, 500, "world");
//   var tick = TASK.setInterval(function() { console.log("tick"); }, 1000);
//   TASK.setTimeout(function() { TASK.clearInterval(tick); }, 3500);
//   TASK.run();           // runs the timers until none is left
//
// A task function is called with the task as `this` and as its first argument, then
// the task's params. A failing task (exception) runs its fail task, if it has one.

function logError(message) {
    if (typeof console !== "undefined" && console.error) console.error(message);
}

function toArray(params) {
    if (typeof params === "undefined" || params === null) return [];
    if (params instanceof Array) return params;
    return [params];
}

function Task(f, params) {
    this.f = f;
    this.params = toArray(params);
    this.nextTask = null;
    this.failTask = null;
    this.when = 0;
    this.delay = 0;
    this.callCount = 0;
    this.cancelled = false;
    this.id = 0;

    this.setNextTask = function(task) {
        this.nextTask = task;
        Task.changes++;   // a chain checked before may have been cut
        return this;
    };
    this.setFailTask = function(task) {
        this.failTask = task || null;
        return this;
    };
    this.setWhen = function(when) {
        this.when = when;
        return this;
    };
    this.setDelay = function(delay) {
        delay = Number(delay);
        this.delay = isNaN(delay) || delay < 0 ? 0 : delay;
        return this;
    };
    this.upCallCount = function() {
        this.callCount++;
        return this;
    };
    this.resetCount = function() {
        this.callCount = 0;
        return this;
    };
    this.cancel = function() {
        this.cancelled = true;
        Task.changes++;   // a chain checked before may have lost a task
        return this;
    };
    this.isDue = function(now) {
        return this.when + this.delay <= now;
    };
}

// options (all optional): now() -> milliseconds, sleep(ms), idleSleep (ms, default 1),
// maxSleep (ms to wait at most between checks, default 50)
Task.changes = 0;   // every cancel() and setNextTask(), for the chain check of TaskQueue.then()

function TaskQueue(options) {
    var o = options || {};
    this._task = null;
    this._running = [];   // the running tasks, outermost first (a task may run the queue itself)
    this._runs = 0;       // tasks started and ended; with Task.changes, says when a checked chain may have changed
    this._live = null;    // the end of the chain as last checked by then(), and the counts then
    this._liveRuns = -1;
    this._liveChanges = -1;
    this._liveHead = null;
    this._keepalive = true;
    this.running = false;
    this.queue = [];
    this.now = o.now || function() { return new Date().getTime(); };
    this.sleep = o.sleep || null;
    this.maxSleep = typeof o.maxSleep === "number" ? o.maxSleep : 50;
    // ms to wait when nothing is waiting: at least 1 (no busy loop), at most maxSleep
    this.idleSleep = Math.max(1, Math.min(typeof o.idleSleep === "number" && !isNaN(o.idleSleep) ? o.idleSleep : 1, this.maxSleep));

    this.put = function(task, delay) {
        if (!(task instanceof Task)) {
            logError("TaskQueue.put: not a task");
            return this;
        }
        this.enqueue(task, delay);
        this._task = task;
        return this;
    };

    // Queues a task without making it the end of the chain that then() appends to. A task
    // that is already waiting is not added twice: it runs once, at the earlier of its two
    // times (a cancelled entry not yet removed is scheduled anew).
    this.enqueue = function(task, delay) {
        var now = this.now(), d = Number(typeof delay !== "undefined" ? delay : task.delay);
        if (isNaN(d) || d < 0) d = 0;   // as setDelay() takes it, before it is compared
        if (this.isQueued(task)) {
            if (task.cancelled || now + d < task.when + task.delay) { task.setWhen(now); task.setDelay(d); }
            task.cancelled = false;
            return;
        }
        task.setWhen(now);
        task.setDelay(d);
        task.cancelled = false;
        this.queue.push(task);
    };

    // Removes and returns the task that is due first (null if none is due yet).
    this.get = function() {
        var now = this.now(), best = -1, bestAt = 0, i, t;
        for (i = 0; i < this.queue.length; i++) {
            t = this.queue[i];
            if (t.cancelled) { this.queue.splice(i, 1); i--; continue; }
            if (best < 0 || t.when + t.delay < bestAt) { best = i; bestAt = t.when + t.delay; }
        }
        if (best < 0 || bestAt > now) return null;
        return this.queue.splice(best, 1)[0];
    };

    // Runs the task that is due first. Returns its result (null if none was due).
    this.next = function() {
        var task = this.get(), result = null;
        if (task == null) return null;
        task.upCallCount();
        task._appendedTo = null;   // it runs now: a later throw of its anchor does not queue it again
        this._runs++;
        this._running.push(task);
        try {
            result = task.f.apply(task, [task].concat(task.params));
        } catch (e) {
            this._running.pop();
            this._runs++;   // a chain appended to while it ran ends here
            logError("Task exception: " + (e && (e.message || e.description) || e));
            // these are queued without moving the end of the chain that then() appends to
            if (task.failTask) this.enqueue(task.failTask, task.failTask.delay);
            // a repeating timer keeps running after its callback throws, as in a browser
            if (task.nextTask === task && !task.cancelled) this.enqueue(task, task.delay);
            else {
                // the chain after it is dropped, but a task that a then() appended while it ran
                // was not part of it when it started: that one (and what follows it) still runs
                for (var t = task.nextTask, seen = {}; t != null && t._walk !== seen; t = t.nextTask) {
                    t._walk = seen;
                    if (t._appendedTo === task) {
                        // enqueue() adds it once, also when it is the fail task queued above
                        if (!t.cancelled) this.enqueue(t, t.delay);
                        break;
                    }
                }
            }
            return null;
        }
        this._running.pop();
        this._runs++;
        // a next task cancelled before it was queued stays cancelled (enqueue() clears the flag)
        if (task.nextTask != null && !task.cancelled && !task.nextTask.cancelled) this.enqueue(task.nextTask, task.nextTask.delay);
        return result;
    };

    // true when the task will still run: it is waiting, or it follows (through next tasks that
    // are not cancelled) a task that is waiting or running now
    // true when the task will still run: it is waiting, or it follows (through next tasks that
    // are not cancelled) a task that is waiting or running now
    this.willRun = function(task) {
        return this.chainHead(task) != null;
    };

    // The waiting or running task that the chain of the task goes on from (null if it will not run).
    this.chainHead = function(task) {
        if (task == null || task.cancelled) return null;
        var heads = this.queue.concat(this._running), seen = {}, i, t;   // seen: a mark of this walk, for cycles
        for (i = 0; i < heads.length; i++) {
            for (t = heads[i]; t != null && !t.cancelled && t._walk !== seen; t = t.nextTask) {
                if (t === task) return heads[i];
                t._walk = seen;
            }
        }
        return null;
    };

    this.then = function(task, delay) {
        if (!(task instanceof Task)) {
            logError("TaskQueue.then: not a task");
            return this;
        }
        if (typeof delay !== "undefined") task.setDelay(delay);
        // a chain whose last task has run or will not run (cancelled, or after a task that threw)
        // is done: the task starts a new one instead of waiting after it
        // the chain is walked again only when a task ran or ended, or a task was cancelled or
        // relinked, since the last check
        var live = this._task != null && this._task === this._live && this._liveRuns === this._runs &&
            this._liveChanges === Task.changes && !this._task.cancelled;
        var head = live ? this._liveHead : this.chainHead(this._task);
        if (head) {
            this._task.setNextTask(task);
            // a chain that goes on from a running task ends if that task throws: then the
            // first task appended while it ran is queued after all (see next())
            for (var i = 0; i < this._running.length; i++) if (this._running[i] === head) task._appendedTo = head;
        } else {
            this.put(task);
            head = task;
        }
        this._task = task;
        this._live = task;   // it is queued, or follows a task that will run
        this._liveHead = head;
        this._liveRuns = this._runs;
        this._liveChanges = Task.changes;
        return this;
    };

    this.isQueued = function(task) {
        for (var i = 0; i < this.queue.length; i++) if (this.queue[i] === task) return true;
        return false;
    };

    // Number of tasks that are waiting (not cancelled).
    this.size = function() {
        var n = 0;
        for (var i = 0; i < this.queue.length; i++) if (!this.queue[i].cancelled) n++;
        return n;
    };

    this.isEmpty = function() {
        return this.size() === 0;
    };

    // Milliseconds until the next task is due (0 if one is due, -1 if none is waiting).
    this.timeToNext = function() {
        var now = this.now(), min = -1;
        for (var i = 0; i < this.queue.length; i++) {
            var t = this.queue[i];
            if (t.cancelled) continue;
            var d = t.when + t.delay - now;
            if (min < 0 || d < min) min = d < 0 ? 0 : d;
        }
        return min;
    };

    this.wait = function(ms) {
        if (this.sleep) { this.sleep(ms); return; }
        if (typeof WScript !== "undefined") { WScript.Sleep(ms); return; }   // (reading WScript.Sleep without calling it fails)
        var end = this.now() + ms;
        while (this.now() < end) {}
    };

    // Runs the due tasks until stop(). With untilEmpty, also returns when no task is left.
    this.run = function(untilEmpty) {
        // A task may run its own queue. The inner run starts like any run (a stop asked before
        // it does not stop it); when it returns, the outer run keeps its state, and it also
        // ends if a stop was asked before or during the inner run.
        var previous = TaskQueue.current, wasRunning = this.running, wasKeepalive = this._keepalive;
        TaskQueue.current = this;
        this._keepalive = true;
        this.running = true;
        try {
            while (this._keepalive) {
                if (untilEmpty && this.isEmpty()) break;
                var d = this.timeToNext();
                if (d === 0) {
                    this.next();
                } else {
                    this.wait(d < 0 ? this.idleSleep : Math.max(1, Math.min(d, this.maxSleep)));
                }
            }
        } finally {
            this.running = wasRunning;
            if (wasRunning) this._keepalive = wasKeepalive && this._keepalive;
            TaskQueue.current = previous;
        }
        return this;
    };

    this.stop = function() {
        this._keepalive = false;
        return this;
    };
}
TaskQueue.current = null;   // the queue whose run() is on the stack

function createTaskQueue(options) {
    return new TaskQueue(options);
}

function createTask(f, params, failTask) {
    if (typeof f !== "function") throw new TypeError("createTask: f must be a function");
    return (new Task(f, params)).setFailTask(failTask);
}

function putTask(q, task, delay) {
    if (!(q instanceof TaskQueue)) throw new TypeError("putTask: not a task queue");
    if (!(task instanceof Task)) throw new TypeError("putTask: not a task");
    return q.put(task, delay);
}

function nextTask(q) {
    return (q || __taskQueue__).next();
}

// run(q): q.run() as before (until stop()). run(): the timers, until none is left.
function run(q, untilEmpty) {
    if (q) return q.run(untilEmpty);
    return __taskQueue__.run(true);
}

// stop(q); stop() stops the queue that is running (or the timer queue).
function stop(q) {
    (q || TaskQueue.current || __taskQueue__).stop();
}

////////////////////////////////////////////////////
// START Global functions
////////////////////////////////////////////////////
var __taskQueue__ = new TaskQueue();
var __timers__ = {};
var __timerCount__ = 0;

function addTimer(f, delay, args, repeat) {
    if (typeof f !== "function") throw new TypeError("The callback must be a function");
    delay = Number(delay);
    if (isNaN(delay) || delay < 0) delay = 0;
    if (repeat && delay < 1) delay = 1;
    var id = ++__timerCount__;
    var task = new Task(function() {
        if (!repeat) delete __timers__[id];
        return f.apply(null, args);
    }, []);
    task.id = id;
    if (repeat) task.setNextTask(task);
    __timers__[id] = task;
    __taskQueue__.put(task, delay);
    return id;
}

function setTimeout(f, delay) {
    return addTimer(f, delay, Array.prototype.slice.call(arguments, 2), false);
}

function setInterval(f, delay) {
    return addTimer(f, delay, Array.prototype.slice.call(arguments, 2), true);
}

// clearTimeout and clearInterval cancel either kind of timer, as in a browser.
function clearTimeout(id) {
    var task = __timers__[id];
    if (!task) return;
    task.cancel();
    delete __timers__[id];
}

var clearInterval = clearTimeout;

exports.__taskQueue__ = __taskQueue__;
exports.setTimeout = setTimeout;
exports.setInterval = setInterval;
exports.clearTimeout = clearTimeout;
exports.clearInterval = clearInterval;

////////////////////////////////////////////////////
// END Global functions
////////////////////////////////////////////////////

exports.Task = Task;
exports.TaskQueue = TaskQueue;

exports.createTaskQueue = createTaskQueue;
exports.createTask = createTask;
exports.putTask = putTask;
exports.nextTask = nextTask;
exports.run = run;
exports.stop = stop;

exports.VERSIONINFO = "Task Module (task.js) version 0.3";
exports.global = global;
exports.require = require;
