"use strict";
// 启动并管理随包的 Next.js standalone 服务。这里只用 Node.js 内置模块，构建脚本的冒烟检查也复用它。
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const host = "127.0.0.1";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function canListen(port, address) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: address, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

// 同时探测回环地址和全部地址，避免抢占其他程序监听在 0.0.0.0 上的同号端口。
async function portIsFree(port) {
  return (await canListen(port, "0.0.0.0")) && (await canListen(port, host));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen({ port: 0, host }, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function serverEnv(overrides) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    // 不把启动环境里的网页版配置（数据库路径、模型密钥等）带进桌面服务。
    if (/^(MNOTES_|LLM_|ELECTRON_|NODE_OPTIONS$|PORT$|HOSTNAME$)/i.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...overrides };
}

async function launch(options, port) {
  const token = crypto.randomBytes(32).toString("hex");
  const instance = crypto.randomUUID();
  const log = options.logFile ? fs.createWriteStream(options.logFile, { flags: "a" }) : null;
  let tail = "";
  let stopping = false;

  const child = spawn(options.node, ["--require", options.guard, path.join(options.serverDir, "server.js")], {
    cwd: options.serverDir,
    env: serverEnv({
      ...options.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(port),
      HOSTNAME: host,
      MNOTES_DB_PATH: options.dbPath,
      MNOTES_DESKTOP_TOKEN: token,
      MNOTES_DESKTOP_INSTANCE: instance,
    }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const spawnError = new Promise(resolve => child.once("error", resolve));
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.stdin.on("error", () => {});
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", chunk => {
      log?.write(chunk);
      tail = (tail + chunk).slice(-4000);
    });
  }
  void exited.then(() => log?.end());

  function stop() {
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve();
    const timer = setTimeout(() => child.kill(), 5000);
    child.stdin.end();
    return exited.then(() => clearTimeout(timer));
  }

  const origin = `http://${host}:${port}`;
  const deadline = Date.now() + (options.timeoutMs ?? 60000);
  let stopped = false;
  void spawnError.then(() => { stopped = true; });
  void exited.then(() => { stopped = true; });
  try {
    for (;;) {
      if (stopped) {
        const error = await Promise.race([spawnError, sleep(50).then(() => null)]);
        if (error) throw fail("RUNTIME_MISSING", `无法启动随包的 Node.js 运行环境：${error.message}`);
        if (/EADDRINUSE/.test(tail)) throw fail("PORT_IN_USE", `端口 ${port} 已被占用。`);
        throw fail("EXITED", `后台服务启动后立即退出。\n${tail.trim().slice(-800)}`);
      }
      if (Date.now() > deadline) throw fail("TIMEOUT", "后台服务没有在预期时间内就绪。");
      try {
        const response = await fetch(`${origin}/api/desktop/health`, {
          headers: { "x-mnotes-desktop-token": token },
          signal: AbortSignal.timeout(3000),
        });
        const body = await response.json().catch(() => null);
        // 只有带着本次生成的实例标识的响应才算就绪，端口上的其他服务不会被误认。
        if (body && body.app === "mnotes" && body.instance === instance) {
          if (response.ok && body.database === "ok") break;
          throw fail("DATABASE", `笔记库无法打开：${body.detail || "未知错误"}`);
        }
      } catch (error) {
        if (error.code === "DATABASE") throw error;
      }
      await sleep(150);
    }
  } catch (error) {
    await stop();
    throw error;
  }

  void exited.then(code => {
    if (!stopping) options.onExit?.(code);
  });
  return { origin, port, token, instance, pid: child.pid, stop, kill: () => child.kill() };
}

// 优先使用上次的端口，被占用时依次尝试后续端口，最后交给系统分配。
async function startServer(options) {
  const candidates = [];
  if (options.preferredPort) {
    for (let offset = 0; offset < 10; offset++) candidates.push(options.preferredPort + offset);
  }
  candidates.push(0, 0, 0);
  for (const candidate of candidates) {
    const port = candidate || (await freePort());
    if (port > 65535 || !(await portIsFree(port))) continue;
    try {
      return await launch(options, port);
    } catch (error) {
      if (error.code !== "PORT_IN_USE") throw error;
    }
  }
  throw fail("PORT_IN_USE", "找不到可用的本机端口，请关闭占用端口的程序后重试。");
}

module.exports = { startServer };
