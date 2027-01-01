console.log("Starting isolated Electron mTLS test");
const { app, BrowserWindow } = require("electron");
const { loadClientCertificate, selectClientCertificate } = require(process.env.TOUCHKIO_CERTIFICATE_MODULE);

process.on("uncaughtException", (error) => {
  console.error(error);
  app.exit(1);
});
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-dev-shm-usage");

const clientCertificate = loadClientCertificate({
  web_client_origin: process.env.TOUCHKIO_TEST_ORIGIN,
  web_client_cert: process.env.TOUCHKIO_TEST_CERT,
  web_client_key: process.env.TOUCHKIO_TEST_KEY,
});
const allowedOrigins = [process.env.TOUCHKIO_TEST_ORIGIN, process.env.TOUCHKIO_TEST_OTHER_ORIGIN];

setTimeout(() => {
  console.error("Timed out waiting for the Electron mTLS test");
  app.exit(1);
}, 15000).unref();

app.on("select-client-certificate", (event, webContents, url, certificates, callback) => {
  console.log(`Client certificate requested: ${url}, candidates: ${certificates.length}`);
  selectClientCertificate(clientCertificate, event, url, certificates, callback);
});
app.on("certificate-error", (event, webContents, url, error, certificate, callback) => {
  event.preventDefault();
  const parsed = new URL(url);
  const origin = parsed.protocol === "wss:" ? `https://${parsed.host}` : parsed.origin;
  callback(allowedOrigins.includes(origin));
});

app.whenReady().then(async () => {
  try {
    console.log("Electron is ready");
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });
    await window.loadURL(process.env.TOUCHKIO_TEST_ORIGIN);
    console.log("Authenticated origin loaded");
    const websocket = process.env.TOUCHKIO_TEST_ORIGIN.replace(/^https:/, "wss:");
    await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const socket = new WebSocket(${JSON.stringify(websocket)});
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => reject(new Error("WebSocket connection failed"));
    })`);
    console.log("Authenticated WebSocket opened");
    await window.webContents.executeJavaScript(`fetch(${JSON.stringify(process.env.TOUCHKIO_TEST_OTHER_ORIGIN)})`);
    console.log("Other origin loaded");
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
