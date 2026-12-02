"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { Disposable, Emitter } = require("@lumine-code/event-kit");

const modulePath = require.resolve("../lib/keyboard-layout");
const nativePath = path.resolve(__dirname, "../build/Release/keyboard-layout-manager.node");
const wrapperSource = fs.readFileSync(modulePath, "utf8");

function runChild(source, { exposeGc = false } = {}) {
  const environment = { ...process.env };
  delete environment.CI;
  const result = spawnSync(process.execPath, [...(exposeGc ? ["--expose-gc"] : []), "-e", source], {
    env: environment,
    encoding: "utf8",
    timeout: 15000,
  });
  const details = [result.error?.message, result.stdout, result.stderr].filter(Boolean).join("\n");
  assert.equal(result.error, undefined, details);
  assert.equal(result.signal, null, details);
  assert.equal(result.status, 0, details);
}

function loadWrapper(t, platform = "linux") {
  const native = {
    layout: "same-layout",
    generation: 1,
    keymapReads: 0,
    dispose: t.mock.fn(),
  };
  class KeyboardLayoutManager {
    constructor(callback) {
      native.notify = callback;
    }

    getCurrentKeyboardLayout() {
      return native.layout;
    }

    getCurrentKeyboardLanguage() {
      return "en";
    }

    getInstalledKeyboardLanguages() {
      return ["en", "en", "pl"];
    }

    getCurrentKeymap() {
      native.keymapReads++;
      return { KeyA: { unmodified: String(native.generation) } };
    }

    dispose() {
      native.dispose();
    }
  }

  const timers = new Map();
  const unref = t.mock.fn();
  const sandbox = {
    module: { exports: {} },
    process: { platform },
    require(id) {
      if (id === "@lumine-code/event-kit") return { Disposable, Emitter };
      if (id === "node:timers") {
        return { setInterval: sandbox.setInterval, clearInterval: sandbox.clearInterval };
      }
      if (id.endsWith("keyboard-layout-manager.node")) return { KeyboardLayoutManager };
      throw new Error(`Unexpected wrapper dependency: ${id}`);
    },
    setInterval(callback) {
      const handle = { unref };
      timers.set(handle, callback);
      return handle;
    },
    clearInterval(handle) {
      timers.delete(handle);
    },
  };
  vm.runInNewContext(wrapperSource, sandbox, { filename: modulePath });
  return { api: sandbox.module.exports, native, timers, unref };
}

describe("Native keyboard layout lifecycle", () => {
  it("collects multiple native managers before the environment exits", () => {
    runChild(
      `
      const { KeyboardLayoutManager } = require(${JSON.stringify(nativePath)});
      for (let index = 0; index < 8; index++) new KeyboardLayoutManager(() => {});
      global.gc();
      setImmediate(() => {
        global.gc();
        setImmediate(() => global.gc());
      });
      `,
      { exposeGc: true },
    );
  });

  it("rejects invalid constructor arguments without breaking finalization", () => {
    runChild(
      `
      const assert = require("node:assert/strict");
      const { KeyboardLayoutManager } = require(${JSON.stringify(nativePath)});
      for (const argument of [undefined, null, false, 1, "callback", {}]) {
        assert.throws(() => new KeyboardLayoutManager(argument), TypeError);
      }
      global.gc();
      setImmediate(() => global.gc());
      `,
      { exposeGc: true },
    );
  });

  it("disposes a native manager repeatedly and rejects subsequent queries", () => {
    runChild(
      `
      const assert = require("node:assert/strict");
      const { KeyboardLayoutManager } = require(${JSON.stringify(nativePath)});
      let manager = new KeyboardLayoutManager(() => {});
      manager.dispose();
      manager.dispose();
      for (const method of [
        "getCurrentKeymap", "getCurrentKeyboardLayout",
        "getCurrentKeyboardLanguage", "getInstalledKeyboardLanguages"
      ]) assert.throws(() => manager[method]());
      manager = null;
      global.gc();
      setImmediate(() => global.gc());
      `,
      { exposeGc: true },
    );
  });

  it("can dispose and reload the public module in one environment", () => {
    runChild(
      `
      const modulePath = ${JSON.stringify(modulePath)};
      for (let index = 0; index < 6; index++) {
        const layout = require(modulePath);
        layout.getCurrentKeymap();
        layout.dispose();
        delete require.cache[modulePath];
        global.gc();
      }
      setImmediate(() => global.gc());
      `,
      { exposeGc: true },
    );
  });

  it("allows multiple workers to read layouts and exit normally", () => {
    runChild(`
      const assert = require("node:assert/strict");
      const { Worker } = require("node:worker_threads");
      const source = ${JSON.stringify(`
        const layout = require(${JSON.stringify(modulePath)});
        layout.observeCurrentKeyboardLayout(() => {});
        layout.getCurrentKeyboardLayout();
        layout.getCurrentKeymap();
      `)};
      Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
        const worker = new Worker(source, { eval: true });
        worker.once("error", reject);
        worker.once("exit", (code) => {
          try { assert.equal(code, 0); resolve(); } catch (error) { reject(error); }
        });
      }))).catch((error) => { console.error(error); process.exitCode = 1; });
    `);
  });

  it("cleans up workers terminated while a layout observer is active", () => {
    runChild(`
      const assert = require("node:assert/strict");
      const { Worker } = require("node:worker_threads");
      const source = ${JSON.stringify(`
        const { parentPort } = require("node:worker_threads");
        const layout = require(${JSON.stringify(modulePath)});
        layout.observeCurrentKeyboardLayout(() => {});
        layout.getCurrentKeymap();
        setInterval(() => {}, 1000);
        parentPort.postMessage("ready");
      `)};
      (async () => {
        for (let index = 0; index < 4; index++) {
          const worker = new Worker(source, { eval: true });
          await new Promise((resolve, reject) => {
            worker.once("message", resolve);
            worker.once("error", reject);
          });
          assert.equal(await worker.terminate(), 1);
        }
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `);
  });
});

describe("Keyboard layout wrapper lifecycle", () => {
  it("refreshes a cached keymap before notifying observers of a same-name change", (t) => {
    const { api, native } = loadWrapper(t);
    const first = api.getCurrentKeymap();
    assert.equal(api.getCurrentKeymap(), first);
    assert.equal(native.keymapReads, 1);

    const observer = t.mock.fn(() => {
      assert.equal(api.getCurrentKeymap().KeyA.unmodified, "2");
    });
    const subscription = api.onDidChangeCurrentKeyboardLayout(observer);
    native.generation = 2;
    native.notify();

    assert.deepEqual(
      observer.mock.calls.map((call) => call.arguments),
      [["same-layout"]],
    );
    assert.notEqual(api.getCurrentKeymap(), first);
    assert.equal(native.keymapReads, 2);
    subscription.dispose();
    api.dispose();
  });

  it("disposes native resources once and rejects new work after disposal", (t) => {
    const { api, native } = loadWrapper(t);
    const observer = t.mock.fn();
    const subscription = api.onDidChangeCurrentKeyboardLayout(observer);
    api.getCurrentKeymap();
    api.dispose();
    api.dispose();
    subscription.dispose();
    native.notify();

    assert.equal(native.dispose.mock.callCount(), 1);
    for (const method of [
      "getCurrentKeymap",
      "getCurrentKeyboardLayout",
      "getCurrentKeyboardLanguage",
      "getInstalledKeyboardLanguages",
    ]) {
      assert.throws(() => api[method](), undefined, method);
    }
    assert.throws(() => api.onDidChangeCurrentKeyboardLayout(observer));
    assert.throws(() => api.observeCurrentKeyboardLayout(observer));
    assert.equal(observer.mock.callCount(), 0);
  });

  it("polls Windows layouts only while subscribed and unreferences the timer", (t) => {
    const { api, native, timers, unref } = loadWrapper(t, "win32");
    assert.equal(timers.size, 0);
    const observer = t.mock.fn();
    const first = api.onDidChangeCurrentKeyboardLayout(observer);
    const second = api.onDidChangeCurrentKeyboardLayout(() => {});
    assert.equal(timers.size, 1);
    assert.equal(unref.mock.callCount(), 1);

    const tick = [...timers.values()][0];
    tick();
    assert.equal(observer.mock.callCount(), 0);
    native.layout = "another-layout";
    tick();
    tick();
    assert.deepEqual(
      observer.mock.calls.map((call) => call.arguments),
      [["another-layout"]],
    );

    first.dispose();
    first.dispose();
    assert.equal(timers.size, 1);
    second.dispose();
    assert.equal(timers.size, 0);
    api.onDidChangeCurrentKeyboardLayout(() => {});
    assert.equal(timers.size, 1);
    api.dispose();
    assert.equal(timers.size, 0);
  });
});
