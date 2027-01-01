const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldRestoreStatus } = require("../js/kiosk");

test("restores fullscreen when the window manager drops it to framed", () => {
  assert.equal(shouldRestoreStatus("Fullscreen", "Framed", "Fullscreen"), true);
});

test("restores fullscreen when it is downgraded to maximized", () => {
  assert.equal(shouldRestoreStatus("Fullscreen", "Maximized", "Fullscreen"), true);
});

test("restores maximized when the window manager drops it to framed", () => {
  assert.equal(shouldRestoreStatus("Maximized", "Framed", "Maximized"), true);
});

test("does not restore when framed status was requested explicitly", () => {
  assert.equal(shouldRestoreStatus("Fullscreen", "Framed", "Framed"), false);
  assert.equal(shouldRestoreStatus("Maximized", "Framed", "Framed"), false);
});

test("does not restore for a normal transition into fullscreen", () => {
  assert.equal(shouldRestoreStatus("Framed", "Maximized", "Maximized"), false);
  assert.equal(shouldRestoreStatus("Framed", "Fullscreen", "Fullscreen"), false);
});

// webview.js needs electron, so run only its updateStatus against a stub window
test("updateStatus reapplies the requested status when the window drops to framed", () => {
  const source = require("node:fs").readFileSync(require.resolve("../js/webview.js"), "utf8");
  const updateStatus = source.match(/^const updateStatus = \(\) => \{[\s\S]*?^\};/m)[0];
  const applied = [];
  const WEBVIEW = {
    tracker: { window: { status: "Fullscreen" } },
    window: {
      requestedStatus: "Fullscreen",
      setStatus: (status) => applied.push(status),
      isFullScreen: () => false,
      isMinimized: () => false,
      isMaximized: () => false,
    },
  };
  new Function("WEBVIEW", "EVENTS", "shouldRestoreStatus", "console", `${updateStatus}\nupdateStatus();`)(
    WEBVIEW,
    { emit: () => {} },
    shouldRestoreStatus,
    { info: () => {} },
  );
  assert.deepEqual(applied, ["Fullscreen"]);
});
