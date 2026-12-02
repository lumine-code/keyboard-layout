"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const KeyboardLayout = require("../lib/keyboard-layout");

describe("Keyboard Layout", () => {
  if (process.platform === "darwin" || process.platform === "win32") {
    describe(".getCurrentKeymap()", function () {
      it("returns characters corresponding to the given DOM 3 keyboard event code based on the current keyboard layout", function () {
        const currentLayout = KeyboardLayout.getCurrentKeyboardLayout();
        switch (currentLayout) {
          case "com.apple.keylayout.Dvorak":
            assert.deepEqual(KeyboardLayout.getCurrentKeymap()["KeyS"], {
              unmodified: "o",
              withShift: "O",
              withAltGraph: "ø",
              withAltGraphShift: "Ø",
            });
            break;

          case "00010409":
            assert.deepEqual(KeyboardLayout.getCurrentKeymap()["KeyS"], {
              unmodified: "o",
              withShift: "O",
              withAltGraph: null,
              withAltGraphShift: null,
            });
            break;

          case "com.apple.keylayout.US":
            assert.deepEqual(KeyboardLayout.getCurrentKeymap()["KeyS"], {
              unmodified: "s",
              withShift: "S",
              withAltGraph: "ß",
              withAltGraphShift: "Í",
            });
            break;

          case "00000409":
            assert.deepEqual(KeyboardLayout.getCurrentKeymap()["KeyS"], {
              unmodified: "s",
              withShift: "S",
              withAltGraph: null,
              withAltGraphShift: null,
            });
            break;

          default: {
            const key = KeyboardLayout.getCurrentKeymap()["KeyS"];
            assert.notEqual(key.unmodified, undefined);
            assert.notEqual(key.withShift, undefined);
            assert.ok(key.withAltGraph === null || typeof key.withAltGraph === "string");
            assert.ok(key.withAltGraphShift === null || typeof key.withAltGraphShift === "string");
          }
        }
      });
    });

    describe(".getCurrentKeyboardLayout()", () => {
      it("returns the current keyboard layout", () => {
        const layout = KeyboardLayout.getCurrentKeyboardLayout();
        assert.equal(typeof layout, "string");
        assert.ok(layout.length > 0);
      });
    });

    describe(".observeCurrentKeyboardLayout(callback)", () => {
      it("calls back immediately with the current keyboard layout", (t) => {
        const callback = t.mock.fn();
        const disposable = KeyboardLayout.observeCurrentKeyboardLayout(callback);
        disposable.dispose();
        assert.equal(callback.mock.callCount(), 1);
        const [layout] = callback.mock.calls[0].arguments;
        assert.equal(typeof layout, "string");
        assert.ok(layout.length > 0);
      });
    });

    describe(".getCurrentKeyboardLanguage()", () => {
      it("returns the current keyboard language", () => {
        const language = KeyboardLayout.getCurrentKeyboardLanguage();
        assert.equal(typeof language, "string");
        assert.ok(language.length > 0);
      });
    });

    describe(".getInstalledKeyboardLanguages()", () => {
      it("returns an array of string keyboard languages", () => {
        const languages = KeyboardLayout.getInstalledKeyboardLanguages();
        assert.ok(Array.isArray(languages));

        if (!(process.platform === "win32" && process.env.CI)) {
          assert.ok(languages.length > 0);
        }

        return (() => {
          for (const language of languages) {
            assert.equal(typeof language, "string");
            assert.ok(language.length > 0);
          }
        })();
      });
    });
  }

  // Smoke tests on Linux
  if (process.platform === "linux") {
    it("exits cleanly after Wayland setup falls back to X11", function () {
      const fs = require("node:fs");
      const os = require("node:os");
      const path = require("node:path");
      const { spawnSync } = require("node:child_process");
      const runtimeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "keyboard-layout-x11-"));
      fs.chmodSync(runtimeDirectory, 0o700);
      const modulePath = require.resolve("../lib/keyboard-layout");
      try {
        // No compositor socket exists here. Every fresh native environment
        // must release its failed Wayland context before exiting through X11.
        for (let iteration = 0; iteration < 6; iteration++) {
          const result = spawnSync(
            process.execPath,
            [
              "-e",
              `const layout = require(${JSON.stringify(modulePath)}); if (!layout.getCurrentKeymap().KeyG) process.exitCode = 1;`,
            ],
            {
              env: {
                ...process.env,
                XDG_RUNTIME_DIR: runtimeDirectory,
                WAYLAND_DISPLAY: "missing-compositor",
              },
              encoding: "utf8",
              timeout: 10000,
            },
          );
          assert.equal(result.error, undefined);
          assert.equal(result.signal, null);
          assert.equal(result.status, 0, result.stderr);
        }
      } finally {
        fs.rmdirSync(runtimeDirectory);
      }
    });

    describe(".getCurrentKeymap() on Linux", function () {
      it("returns a keymap with unmodified and shift-modified keys without blowing up (basic smoke test)", function () {
        const keymap = KeyboardLayout.getCurrentKeymap();
        console.log("KEYMAP:", keymap);
        assert.notEqual(keymap.KeyG.unmodified, undefined);
        assert.notEqual(keymap.KeyG.withShift, undefined);
      });
    });

    describe(".getCurrentKeyboardLayout() on Linux", function () {
      it("returns an identifier for the current keyboard layout (basic smoke test)", function () {
        let layout = KeyboardLayout.getCurrentKeyboardLayout();
        console.warn("Linux keyboard layout:", layout);
        assert.notEqual(layout, undefined);
      });
    });
  }
});
