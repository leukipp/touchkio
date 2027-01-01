const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("Certbot deploy hook imports and replaces credentials only after successful renewal", {
  skip: process.platform !== "linux" || process.env.TOUCHKIO_TEST_ROOT_HOOK !== "1",
  timeout: 60000,
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "touchkio-certbot-"));
  const target = path.join(directory, "deployed");
  t.after(() => {
    if (fs.existsSync(target)) {
      execFileSync("sudo", ["-n", "rm", "-f", "--", path.join(target, "fullchain.pem"), path.join(target, "privkey.pem")], { stdio: "ignore" });
      execFileSync("sudo", ["-n", "rmdir", "--", target], { stdio: "ignore" });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const database = path.join(directory, "nssdb");
  const lineage = path.join(directory, "lineage");
  fs.mkdirSync(database);
  fs.mkdirSync(lineage);
  const run = (command, args) => execFileSync(command, args, { stdio: "pipe" });
  run("certutil", ["-N", "-d", `sql:${database}`, "--empty-password"]);

  const createIdentity = (name) => {
    const cert = path.join(directory, `${name}.pem`);
    const key = path.join(directory, `${name}.key`);
    run("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", `/CN=${name}`, "-keyout", key, "-out", cert,
    ]);
    return { cert, key };
  };
  const first = createIdentity("first");
  const second = createIdentity("second");
  const hook = path.join(__dirname, "..", "scripts", "certbot-client-deploy.sh");
  const deploy = (renewedLineage) => run("sudo", [
    "-n", "env", `RENEWED_LINEAGE=${renewedLineage}`, "sh", hook,
    os.userInfo().username, lineage, target, database, "--no-restart",
  ]);
  const setLineage = (identity) => {
    fs.copyFileSync(identity.cert, path.join(lineage, "fullchain.pem"));
    fs.copyFileSync(identity.key, path.join(lineage, "privkey.pem"));
  };
  const rollbackMocks = path.join(directory, "rollback-mocks");
  fs.mkdirSync(rollbackMocks);
  fs.writeFileSync(path.join(rollbackMocks, "mv"), `#!/bin/sh
for arg do destination=$arg; done
case "$destination" in
  */fullchain.pem) echo "simulated certificate replacement failure" >&2; exit 1 ;;
esac
case "$*" in
  *".previous-key."*) if [ "\${FAIL_ROLLBACK:-}" = 1 ]; then exit 1; fi ;;
esac
exec /bin/mv "$@"
`, { mode: 0o755 });
  const failDeploy = (failRollback = false) => run("sudo", [
    "-n", "env", `RENEWED_LINEAGE=${lineage}`, `PATH=${rollbackMocks}:/usr/sbin:${process.env.PATH}`,
    `FAIL_ROLLBACK=${failRollback ? 1 : 0}`, "sh", hook,
    os.userInfo().username, lineage, target, database, "--no-restart",
  ]);
  const expectCertificateFailure = (failRollback = false) => {
    let message;
    assert.throws(() => failDeploy(failRollback), (error) => {
      message = error.stderr.toString();
      assert.match(message, /simulated certificate replacement failure/);
      if (failRollback) assert.match(message, /Could not restore the previous private key/);
      return true;
    });
    return message;
  };

  setLineage(first);
  deploy("/unrelated");
  assert.equal(fs.existsSync(target), false);
  expectCertificateFailure();
  assert.equal(fs.existsSync(path.join(target, "privkey.pem")), false);
  assert.equal(fs.existsSync(path.join(target, "fullchain.pem")), false);
  deploy(lineage);
  assert.equal(fs.readFileSync(path.join(target, "fullchain.pem"), "utf8"), fs.readFileSync(first.cert, "utf8"));
  assert.equal(fs.statSync(target).mode & 0o777, 0o750);
  assert.equal(fs.statSync(path.join(target, "privkey.pem")).mode & 0o777, 0o640);
  assert.equal(fs.statSync(path.join(target, "privkey.pem")).uid, 0);
  assert.throws(() => run("sudo", ["-n", "-u", "nobody", "test", "-r", path.join(target, "privkey.pem")]));

  const runtime = `/run/user/${os.userInfo().uid}`;
  if (!fs.existsSync(path.join(runtime, "bus")) && fs.existsSync(path.join(runtime, "systemd", "private"))) {
    const mocks = path.join(directory, "mocks");
    fs.mkdirSync(mocks);
    fs.writeFileSync(path.join(mocks, "runuser"), `#!/bin/sh
case "$*" in
  *" systemctl --user show "*) echo inactive ;;
  *" systemctl --user restart "*) exit 1 ;;
  *) exec /usr/sbin/runuser "$@" ;;
esac
`, { mode: 0o755 });
    const output = run("sudo", [
      "-n", "env", `RENEWED_LINEAGE=${lineage}`, `PATH=${mocks}:${process.env.PATH}`,
      "sh", hook, os.userInfo().username, lineage, target, database,
    ]).toString();
    assert.match(output, /TouchKio service is inactive/);
  }

  setLineage(second);
  expectCertificateFailure();
  assert.equal(fs.readFileSync(path.join(target, "fullchain.pem"), "utf8"), fs.readFileSync(first.cert, "utf8"));
  assert.ok(fs.readFileSync(path.join(target, "privkey.pem")).equals(fs.readFileSync(first.key)));
  assert.deepEqual(fs.readdirSync(target).sort(), ["fullchain.pem", "privkey.pem"]);

  const rollbackError = expectCertificateFailure(true);
  const backups = fs.readdirSync(target).filter((name) => name.startsWith(".previous-key."));
  assert.equal(backups.length, 1);
  const backup = path.join(target, backups[0]);
  assert.ok(rollbackError.includes(backup));
  assert.ok(fs.readFileSync(backup).equals(fs.readFileSync(first.key)));
  assert.equal(fs.statSync(backup).mode & 0o777, 0o640);
  run("sudo", ["-n", "mv", "-fT", "--", backup, path.join(target, "privkey.pem")]);

  deploy(lineage);
  assert.equal(fs.readFileSync(path.join(target, "fullchain.pem"), "utf8"), fs.readFileSync(second.cert, "utf8"));
  fs.copyFileSync(first.key, path.join(lineage, "privkey.pem"));
  assert.throws(() => deploy(lineage));
  assert.equal(fs.readFileSync(path.join(target, "fullchain.pem"), "utf8"), fs.readFileSync(second.cert, "utf8"));
  assert.ok(fs.readFileSync(path.join(target, "privkey.pem")).equals(fs.readFileSync(second.key)));
});
