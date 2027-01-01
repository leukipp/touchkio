const fs = require("fs");
const https = require("https");
const tls = require("tls");
const { X509Certificate } = require("crypto");

const loadClientCertificate = (args) => {
  const keys = ["web_client_origin", "web_client_cert", "web_client_key"];
  if (!keys.some((key) => key in args)) {
    return null;
  }
  if (keys.some((key) => typeof args[key] !== "string" || !args[key].trim())) {
    throw new Error("Client certificate requires --web-client-origin, --web-client-cert and --web-client-key");
  }

  const url = new URL(args.web_client_origin);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("--web-client-origin must be an HTTPS origin without a path, query or credentials");
  }

  const cert = fs.readFileSync(args.web_client_cert);
  const key = fs.readFileSync(args.web_client_key);
  tls.createSecureContext({ cert, key });
  return { origin: url.origin, cert, key, fingerprint: new X509Certificate(cert).fingerprint256 };
};

const selectClientCertificate = (clientCertificate, event, url, certificates, callback) => {
  event.preventDefault();
  let origin;
  try {
    const parsed = new URL(url.includes("://") ? url : `https://${url}`);
    origin = parsed.protocol === "wss:" ? `https://${parsed.host}` : parsed.origin;
  } catch (error) {
    console.error("Invalid client certificate request URL:", error.message);
    callback();
    return;
  }
  if (origin !== clientCertificate.origin) {
    callback();
    return;
  }

  const certificate = certificates.find((candidate) => {
    try {
      return new X509Certificate(candidate.data).fingerprint256 === clientCertificate.fingerprint;
    } catch (error) {
      console.warn("Unable to read a client certificate from the system store:", error.message);
      return false;
    }
  });
  if (!certificate) {
    console.error("Configured client certificate was not found in the system certificate store");
    callback();
    return;
  }
  callback(certificate);
};

const connectionOptions = (url, clientCertificate, ignoreCertificateErrors) => {
  const matches = clientCertificate && new URL(url).origin === clientCertificate.origin;
  const agentOptions = { rejectUnauthorized: !ignoreCertificateErrors };
  if (matches) {
    agentOptions.cert = clientCertificate.cert;
    agentOptions.key = clientCertificate.key;
  }

  const options = { httpsAgent: new https.Agent(agentOptions) };
  if (matches) {
    options.maxRedirects = 0;
    options.validateStatus = (status) => status >= 200 && status < 400;
  }
  return options;
};

module.exports = { loadClientCertificate, connectionOptions, selectClientCertificate };
