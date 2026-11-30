import http from "node:http";
import net from "node:net";
import next from "next";

function parseArgs(argv) {
  let dev = false;
  let port = Number(process.env.PORT || 3000);
  let hostname = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "dev" || arg === "--dev") {
      dev = true;
    } else if (arg === "--port" || arg === "-p") {
      port = Number(argv[++i]);
    } else if (arg.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
    } else if (arg === "--hostname" || arg === "-H") {
      hostname = argv[++i] ?? null;
    } else if (arg.startsWith("--hostname=")) {
      hostname = arg.slice("--hostname=".length);
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("Invalid port:", port);
    process.exit(1);
  }
  return { dev, port, hostname };
}

function listenAsync(server, options) {
  return new Promise((resolve, reject) => {
    const onError = err => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options);
  });
}

const { dev, port, hostname } = parseArgs(process.argv.slice(2));
const app = next({
  dev,
  dir: process.cwd(),
  hostname: hostname || "localhost",
  port,
  webpack: true,
});

await app.prepare();
const handle = app.getRequestHandler();
const upgrade = app.getUpgradeHandler();

function createNodeServer() {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      console.error(err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    upgrade(req, socket, head).catch(() => {
      socket.destroy();
    });
  });
  return server;
}

const servers = [];

if (hostname && hostname !== "localhost") {
  const single = createNodeServer();
  await listenAsync(single, { port, host: hostname });
  servers.push(single);
  const displayHost = net.isIPv6(hostname) ? `[${hostname}]` : hostname;
  console.log(`  ▲ MNotes (${dev ? "dev" : "production"}) ready on http://${displayHost}:${port}`);
} else {
  const ipv4Server = createNodeServer();
  await listenAsync(ipv4Server, { port, host: "127.0.0.1" });
  servers.push(ipv4Server);

  let ipv6Bound = false;
  const ipv6Server = createNodeServer();
  try {
    await listenAsync(ipv6Server, { port, host: "::1", ipv6Only: true });
    servers.push(ipv6Server);
    ipv6Bound = true;
  } catch (err) {
    if (err?.code !== "EAFNOSUPPORT" && err?.code !== "EADDRNOTAVAIL") {
      console.warn(`  ! IPv6 loopback [::1]:${port} skipped (${err?.code || err?.message})`);
    }
  }

  console.log(`  ▲ MNotes (${dev ? "dev" : "production"}) ready on:`);
  console.log(`    - Local (localhost): http://localhost:${port}`);
  console.log(`    - Local (IPv4):      http://127.0.0.1:${port}`);
  if (ipv6Bound) {
    console.log(`    - Local (IPv6):      http://[::1]:${port}`);
  }
}

function shutdown() {
  for (const srv of servers) {
    srv.close();
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
