const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { X509Certificate } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("NSS import preserves unrelated certificates and accepts renewed identities", { skip: process.platform !== "linux" }, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "touchkio-nss-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, "nssdb");
  fs.mkdirSync(database);
  const run = (command, args) => execFileSync(command, args, { stdio: "pipe" });
  run("certutil", ["-N", "-d", `sql:${database}`, "--empty-password"]);

  const createIdentity = (name) => {
    const cert = path.join(directory, `${name}.pem`);
    const key = path.join(directory, `${name}.key`);
    run("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", `/CN=${name}`, "-keyout", key, "-out", cert,
    ]);
    const fingerprint = new X509Certificate(fs.readFileSync(cert)).fingerprint256.replaceAll(":", "");
    return { cert, key, nickname: `TouchKio-${fingerprint}` };
  };
  const first = createIdentity("first");
  const second = createIdentity("second");
  const importer = path.join(__dirname, "..", "scripts", "import-client-certificate.sh");
  const importIdentity = (identity) => run("sh", [importer, identity.cert, identity.key, database]);
  const exportIdentity = (identity) =>
    run("pk12util", ["-o", path.join(directory, "export.p12"), "-d", `sql:${database}`, "-n", identity.nickname, "-K", "", "-W", ""]);

  importIdentity(first);
  importIdentity(first);
  const certificates = run("certutil", ["-L", "-d", `sql:${database}`]).toString();
  assert.equal(certificates.split(first.nickname).length - 1, 1);
  exportIdentity(first);
  importIdentity(second);
  exportIdentity(first);
  exportIdentity(second);
  assert.throws(() => run("sh", [importer, first.cert, second.key, database]));
  assert.throws(() => run("sh", [importer, first.cert, first.key, path.join(directory, "missing")]));
  const protectedDatabase = path.join(directory, "protected");
  fs.mkdirSync(protectedDatabase);
  const password = path.join(directory, "password");
  fs.writeFileSync(password, "test-password\n", { mode: 0o600 });
  run("certutil", ["-N", "-d", `sql:${protectedDatabase}`, "-f", password]);
  assert.throws(() => run("sh", [importer, first.cert, first.key, protectedDatabase]));
});
