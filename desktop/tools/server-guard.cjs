"use strict";
// 由桌面启动器通过 `node --require` 预加载到 Next.js standalone 服务进程，不改动 server.js。
// 1. 只放行带有本轮会话令牌的请求。
// 2. 启动器退出（包括异常退出）时 stdin 管道关闭，服务随之结束，不留下后台进程。
const http = require("node:http");
const { timingSafeEqual } = require("node:crypto");

const token = Buffer.from(process.env.MNOTES_DESKTOP_TOKEN || "");
if (token.length < 32) {
  console.error("MNotes desktop: session token is missing.");
  process.exit(64);
}

function authorized(request) {
  const given = Buffer.from(String(request.headers["x-mnotes-desktop-token"] || ""));
  return given.length === token.length && timingSafeEqual(given, token);
}

const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  const emit = server.emit;
  server.emit = function (event, request, response) {
    if (event === "request" && !authorized(request)) {
      response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      response.end("Forbidden");
      return true;
    }
    if (event === "upgrade" && !authorized(request)) {
      request.socket.destroy();
      return true;
    }
    return emit.apply(this, arguments);
  };
  return server;
};

const stop = () => process.exit(0);
process.stdin.on("end", stop);
process.stdin.on("close", stop);
process.stdin.on("error", stop);
process.stdin.resume();
