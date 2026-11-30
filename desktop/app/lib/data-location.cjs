"use strict";
// 桌面笔记库的位置。默认在系统的用户数据目录；用户改到别处后，默认目录里只留一个记录新位置的小文件。
const fs = require("node:fs");
const path = require("node:path");
const library = require("./library.cjs");

const pointerName = "data-location.json";
// 一起搬走的内容。浏览器内核的缓存不搬，会在新位置重新生成。
const moved = ["data", "backups", "logs", "desktop-state.json"];

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
function inside(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function read(home) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(home, pointerName), "utf8"));
    return value && typeof value.dir === "string" && path.isAbsolute(value.dir) ? value : null;
  } catch {
    return null;
  }
}

function write(home, value) {
  const file = path.join(home, pointerName);
  if (!value) return fs.rmSync(file, { force: true });
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

// 目录里除了位置记录之外的内容。
function entries(dir, home) {
  try {
    return fs.readdirSync(dir).filter(name => !(samePath(dir, home) && name === pointerName));
  } catch {
    return [];
  }
}

// 选中的新位置不合适时返回原因。
function problem(home, current, target, installDir) {
  if (samePath(target, current)) return "笔记库已经在这个位置。";
  if (installDir && inside(target, installDir)) return "不能放在程序的安装目录里，升级或卸载时这里的文件会被删除。";
  if (inside(target, current)) return "不能放在当前数据文件夹的里面。";
  if (entries(target, home).length) return "请选择一个空文件夹。";
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, "");
    fs.rmSync(probe);
  } catch (error) {
    return `这个文件夹不能写入：${error.message}`;
  }
  return null;
}

// 记下要搬去的位置，下次启动时完成搬移。
function request(home, current, target) {
  write(home, { dir: target, moveFrom: current });
}

// 撤销还没开始的搬移。
function cancel(home, current) {
  write(home, samePath(current, home) ? null : { dir: current });
}

// 启动时在 Electron 就绪之前调用，返回本次使用的数据目录。
// 有待完成的搬移时：先复制，核对笔记库一致后才删除原位置；任何一步失败都留在原位置。
function resolve(home, tools, report) {
  const location = read(home);
  if (!location) return home;
  if (!location.moveFrom) return location.dir;

  const from = location.moveFrom;
  const to = location.dir;
  let copying = false;
  try {
    if (!fs.existsSync(from)) throw new Error("原来的数据文件夹现在无法访问。");
    fs.mkdirSync(to, { recursive: true });
    if (entries(to, home).length) throw new Error("目标文件夹不是空的。");
    copying = true;
    for (const name of moved) {
      const source = path.join(from, name);
      if (fs.existsSync(source)) fs.cpSync(source, path.join(to, name), { recursive: true });
    }
    const db = path.join("data", "notes.sqlite");
    if (fs.existsSync(path.join(from, db))) {
      const before = library.inspectSync(tools, path.join(from, db));
      const after = library.inspectSync(tools, path.join(to, db));
      const same = value => JSON.stringify([value.notes, value.folders, value.digest]);
      if (after.integrity !== "ok" || same(before) !== same(after)) throw new Error("复制后的笔记库与原来的不一致。");
    }
  } catch (error) {
    if (copying) {
      for (const name of entries(to, home)) fs.rmSync(path.join(to, name), { recursive: true, force: true });
    }
    write(home, samePath(from, home) ? null : { dir: from });
    report(`笔记库没有移动，仍在原来的位置：\n${from}\n\n${error.message}`);
    return from;
  }

  write(home, samePath(to, home) ? null : { dir: to });
  for (const name of entries(from, home)) {
    try {
      fs.rmSync(path.join(from, name), { recursive: true, force: true });
    } catch {}
  }
  if (!samePath(from, home)) {
    try {
      fs.rmdirSync(from);
    } catch {}
  }
  return to;
}

module.exports = { cancel, problem, request, resolve };
