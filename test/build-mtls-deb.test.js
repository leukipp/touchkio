const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("package builder refuses unknown inputs and existing output", { skip: process.platform !== "linux" }, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "touchkio-package-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const input = path.join(directory, "input.deb");
  const output = path.join(directory, "output.deb");
  const builder = path.join(__dirname, "..", "scripts", "build-mtls-deb.sh");
  fs.writeFileSync(input, "not a package");
  assert.throws(() => execFileSync("sh", [builder, input, output], { stdio: "pipe" }));
  assert.equal(fs.existsSync(output), false);
  fs.writeFileSync(output, "existing");
  assert.throws(() => execFileSync("sh", [builder, input, output], { stdio: "pipe" }));
  assert.equal(fs.readFileSync(output, "utf8"), "existing");
});
