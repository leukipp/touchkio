const { app, BrowserWindow, netLog } = require("electron");
const { loadClientCertificate, selectClientCertificate } = require(process.env.TOUCHKIO_CERTIFICATE_MODULE);

app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-dev-shm-usage");

process.on("uncaughtException", (error) => {
  console.error("Live probe failed:", error.message);
  app.exit(1);
});

const clientCertificate = loadClientCertificate({
  web_client_origin: process.env.TOUCHKIO_TEST_ORIGIN,
  web_client_cert: process.env.TOUCHKIO_TEST_CERT,
  web_client_key: process.env.TOUCHKIO_TEST_KEY,
});
app.on("select-client-certificate", (event, webContents, url, certificates, callback) => {
  console.log(`Client certificate requested by ${url}; candidates: ${certificates.length}`);
  selectClientCertificate(clientCertificate, event, url, certificates, (selected) => {
    console.log(`Configured identity selected: ${Boolean(selected)}`);
    callback(selected);
  });
});
app.on("certificate-error", (event, webContents, url, error) => {
  console.error("Server certificate error:", error);
});

setTimeout(() => {
  console.error("Live probe timed out");
  app.exit(1);
}, 30000).unref();

app.whenReady().then(async () => {
  let exitCode = 0;
  try {
    if (process.env.TOUCHKIO_TEST_NETLOG) {
      await netLog.startLogging(process.env.TOUCHKIO_TEST_NETLOG);
    }
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });
    await window.loadURL(clientCertificate.origin);
    console.log("Home Assistant page loaded with verified server TLS");
    const websocket = `${clientCertificate.origin.replace(/^https:/, "wss:")}/api/websocket`;
    await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const socket = new WebSocket(${JSON.stringify(websocket)});
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => reject(new Error("Home Assistant WebSocket connection failed"));
    })`);
    console.log("Home Assistant WebSocket opened");
  } catch (error) {
    console.error("Live probe failed:", error.message);
    exitCode = 1;
  } finally {
    if (netLog.currentlyLogging) {
      await netLog.stopLogging();
    }
    app.exit(exitCode);
  }
});
