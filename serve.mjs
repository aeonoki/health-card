import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { createCardApi } from "./sqlcipher.mjs";

try {
  loadEnvFile(".env.local");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const cardApi = createCardApi({
  executable: process.env.HEALTH_CARD_SQLCIPHER || "sqlcipher",
  database: process.env.HEALTH_CARD_DB,
  onUnlock: () => console.log("SQLCipher: база открыта."),
});

const assets = new Map([
  ["/", ["index.html", "text/html;charset=utf-8"]],
  ["/index.html", ["index.html", "text/html;charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css;charset=utf-8"]],
  ["/ui.css", ["ui.css", "text/css;charset=utf-8"]],
  ["/storage.js", ["storage.js", "text/javascript;charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript;charset=utf-8"]],
  ["/sw.js", ["sw.js", "text/javascript;charset=utf-8"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json"]],
  ["/nav-icons.png", ["nav-icons.png", "image/png"]],
  ["/icon-192.png", ["icon-192.png", "image/png"]],
  ["/icon-512.png", ["icon-512.png", "image/png"]],
]);
const host = "127.0.0.1";
const port = Number(process.env.HEALTH_CARD_PORT || 8127);

const server = createServer(async (request, response) => {
  const address = host + ":" + server.address().port;
  if (request.headers.host !== address) {
    response.writeHead(403).end();
    return;
  }
  if (request.url?.startsWith("/api/")) {
    await cardApi(request, response, "http://" + address);
    return;
  }
  const asset = assets.get(request.url?.split("?")[0]);
  if (!asset || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  const [name, contentType] = asset;
  try {
    const bytes = await readFile(new URL("./" + name, import.meta.url));
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": bytes.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  } catch {
    response.writeHead(500).end();
  }
});
server.listen(port, host, () => process.stdout.write("http://" + host + ":" + server.address().port + "/\n"));
