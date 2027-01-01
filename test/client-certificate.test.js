const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const axios = require("axios");
const { loadClientCertificate, connectionOptions, selectClientCertificate } = require("../js/client-certificate");

let fixture;

before(() => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "touchkio-mtls-"));
  fixture = {
    directory,
    cert: path.join(directory, "cert.pem"),
    key: path.join(directory, "key.pem"),
  };
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=localhost", "-keyout", fixture.key, "-out", fixture.cert,
    ],
    { stdio: "ignore" },
  );
});

after(() => {
  if (fixture) {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
  }
});

const config = (origin) => ({
  web_client_origin: origin,
  web_client_cert: fixture.cert,
  web_client_key: fixture.key,
});

test("client certificates are optional and incomplete or invalid settings fail explicitly", () => {
  assert.equal(loadClientCertificate({}), null);
  assert.throws(() => loadClientCertificate({ web_client_origin: "https://localhost" }), /requires/);
  assert.throws(() => loadClientCertificate(config("http://localhost")), /HTTPS origin/);
  assert.throws(() => loadClientCertificate(config("https://localhost/path")), /HTTPS origin/);
  assert.throws(() => loadClientCertificate(config("https://user:pass@localhost")), /HTTPS origin/);
  assert.throws(() => loadClientCertificate({ ...config("https://localhost"), web_client_key: "missing.pem" }));
});

test("client credentials are restricted to one origin and are not forwarded through redirects", () => {
  const certificate = loadClientCertificate(config("https://localhost:443"));
  const matched = connectionOptions("https://localhost/dashboard", certificate, false);
  assert.equal(matched.httpsAgent.options.cert, certificate.cert);
  assert.equal(matched.httpsAgent.options.key, certificate.key);
  assert.equal(matched.httpsAgent.options.rejectUnauthorized, true);
  assert.equal(matched.maxRedirects, 0);
  assert.equal(matched.validateStatus(302), true);
  assert.equal(matched.validateStatus(400), false);

  for (const url of ["https://other.example/", "https://localhost:444/", "http://localhost/"]) {
    const options = connectionOptions(url, certificate, false);
    assert.equal(options.httpsAgent.options.cert, undefined);
    assert.equal(options.httpsAgent.options.key, undefined);
    assert.equal(options.maxRedirects, undefined);
  }
});

test("Electron selects only the configured certificate for the configured origin", () => {
  const certificate = loadClientCertificate(config("https://localhost"));
  const candidate = { data: fs.readFileSync(fixture.cert, "utf8") };
  let selected;
  let prevented = false;
  const event = { preventDefault: () => (prevented = true) };
  selectClientCertificate(certificate, event, "https://localhost/dashboard", [candidate], (value) => (selected = value));
  assert.equal(prevented, true);
  assert.equal(selected, candidate);

  selectClientCertificate(certificate, event, "localhost:443", [candidate], (value) => (selected = value));
  assert.equal(selected, candidate);
  selectClientCertificate(certificate, event, "wss://localhost/socket", [candidate], (value) => (selected = value));
  assert.equal(selected, candidate);

  prevented = false;
  selectClientCertificate(certificate, event, "https://other.example/", [candidate], (value) => (selected = value));
  assert.equal(prevented, true);
  assert.equal(selected, undefined);
});

test("an mTLS server accepts the configured identity and rejects an unconfigured origin", async (t) => {
  let requests = 0;
  const cert = fs.readFileSync(fixture.cert);
  const key = fs.readFileSync(fixture.key);
  const server = https.createServer({ cert, key, ca: cert, requestCert: true, rejectUnauthorized: true }, (req, res) => {
    requests++;
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const origin = `https://127.0.0.1:${server.address().port}`;
  const request = (options) =>
    new Promise((resolve, reject) => {
      https.get(origin, { agent: options.httpsAgent }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      }).on("error", reject);
    });

  const certificate = loadClientCertificate(config(origin));
  await assert.rejects(request(connectionOptions(origin, null, true)));
  await assert.rejects(request(connectionOptions(origin, { ...certificate, origin: "https://other.example" }, true)));
  assert.equal(await request(connectionOptions(origin, certificate, true)), 200);
  assert.equal(requests, 1);
});

test("the Axios connection probe authenticates without following redirects to other origins", async (t) => {
  const cert = fs.readFileSync(fixture.cert);
  const key = fs.readFileSync(fixture.key);
  let destinationConnections = 0;
  const destination = https.createServer({ cert, key }, (req, res) => res.end("unexpected"));
  destination.on("connection", () => destinationConnections++);
  await new Promise((resolve) => destination.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => destination.close(resolve)));

  const server = https.createServer({ cert, key, ca: cert, requestCert: true, rejectUnauthorized: true }, (req, res) => {
    res.writeHead(302, { location: `https://127.0.0.1:${destination.address().port}/` });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const origin = `https://127.0.0.1:${server.address().port}`;
  const certificate = loadClientCertificate(config(origin));
  await assert.rejects(axios.get(origin, { ...connectionOptions(origin, certificate, false), timeout: 3000 }));
  const response = await axios.get(origin, { ...connectionOptions(origin, certificate, true), timeout: 3000 });
  assert.equal(response.status, 302);
  assert.equal(destinationConnections, 0);
});
