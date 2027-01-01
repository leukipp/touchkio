const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("Electron uses the NSS identity only for the configured origin", {
  skip: process.platform !== "linux" || !process.env.TOUCHKIO_ELECTRON || !process.env.DISPLAY,
  timeout: 60000,
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "touchkio-electron-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, ".pki", "nssdb");
  fs.mkdirSync(database, { recursive: true });
  const rootCert = path.join(directory, "root.pem");
  const rootKey = path.join(directory, "root.key");
  const intermediateCert = path.join(directory, "intermediate.pem");
  const intermediateKey = path.join(directory, "intermediate.key");
  const certPath = path.join(directory, "fullchain.pem");
  const keyPath = path.join(directory, "client.key");
  const run = (command, args) => execFileSync(command, args, { stdio: "pipe" });
  run("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=test-root", "-keyout", rootKey, "-out", rootCert,
  ]);
  const sign = (name, issuerCert, issuerKey, key, output, extensions) => {
    const request = path.join(directory, `${name}.csr`);
    const extensionFile = path.join(directory, `${name}.ext`);
    fs.writeFileSync(extensionFile, extensions);
    run("openssl", ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${name}`, "-keyout", key, "-out", request]);
    run("openssl", [
      "x509", "-req", "-in", request, "-CA", issuerCert, "-CAkey", issuerKey,
      "-CAcreateserial", "-days", "1", "-extfile", extensionFile, "-out", output,
    ]);
  };
  sign("intermediate", rootCert, rootKey, intermediateKey, intermediateCert,
    "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n");
  const clientCert = path.join(directory, "client.pem");
  sign("client", intermediateCert, intermediateKey, keyPath, clientCert,
    "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=clientAuth\n");
  fs.writeFileSync(certPath, fs.readFileSync(clientCert, "utf8") + fs.readFileSync(intermediateCert, "utf8"));
  run("certutil", ["-N", "-d", `sql:${database}`, "--empty-password"]);
  run("sh", [path.join(__dirname, "..", "scripts", "import-client-certificate.sh"), certPath, keyPath, database]);

  const cert = fs.readFileSync(rootCert);
  const key = fs.readFileSync(rootKey);
  const authorized = [];
  const sockets = new Set();
  const createServer = (requireCertificate) => {
    const instance = https.createServer({
      cert, key, ca: cert, requestCert: true, rejectUnauthorized: requireCertificate,
    }, (req, res) => {
      authorized.push(req.socket.authorized);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.end("ok");
    });
    instance.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    instance.on("upgrade", (req, socket) => {
      authorized.push(req.socket.authorized);
      const accept = createHash("sha1")
        .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    });
    return instance;
  };
  const server = createServer(true);
  const other = createServer(false);
  await Promise.all([server, other].map((instance) => new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve))));
  t.after(() => Promise.all([server, other].map((instance) => {
    for (const socket of sockets) socket.destroy();
    instance.closeAllConnections();
    return new Promise((resolve) => instance.close(resolve));
  })));

  const origin = `https://127.0.0.1:${server.address().port}`;
  const otherOrigin = `https://127.0.0.1:${other.address().port}`;
  const environment = {
    ...process.env,
    HOME: directory,
    XDG_CONFIG_HOME: path.join(directory, "config"),
    TOUCHKIO_CERTIFICATE_MODULE: path.join(__dirname, "..", "js", "client-certificate.js"),
    TOUCHKIO_TEST_ORIGIN: origin,
    TOUCHKIO_TEST_OTHER_ORIGIN: otherOrigin,
    TOUCHKIO_TEST_CERT: certPath,
    TOUCHKIO_TEST_KEY: keyPath,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  const app = path.join(directory, "app");
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ main: "index.js" }));
  const runner = path.join(__dirname, "..", "test-support", "electron-client.js");
  fs.writeFileSync(path.join(app, "index.js"), `require(${JSON.stringify(runner)});\n`);
  const runElectron = () => new Promise((resolve, reject) => {
    const child = spawn(process.env.TOUCHKIO_ELECTRON, [app], { env: environment, stdio: "inherit" });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Electron test timed out"));
    }, 25000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Electron test exited with code ${code}`));
    });
  });
  await runElectron();
  assert.deepEqual(authorized, [true, true, false]);

  const renewedRequest = path.join(directory, "renewed.csr");
  const renewedCert = path.join(directory, "renewed.pem");
  run("openssl", ["req", "-new", "-key", keyPath, "-subj", "/CN=client", "-out", renewedRequest]);
  run("openssl", [
    "x509", "-req", "-in", renewedRequest, "-CA", intermediateCert, "-CAkey", intermediateKey,
    "-CAcreateserial", "-days", "1", "-extfile", path.join(directory, "client.ext"), "-out", renewedCert,
  ]);
  fs.writeFileSync(certPath, fs.readFileSync(renewedCert, "utf8") + fs.readFileSync(intermediateCert, "utf8"));
  run("sh", [path.join(__dirname, "..", "scripts", "import-client-certificate.sh"), certPath, keyPath, database]);
  authorized.length = 0;
  await runElectron();
  assert.deepEqual(authorized, [true, true, false]);
});
