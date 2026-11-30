// 生成桌面版用到的图标和安装界面图片，输出到 desktop/assets。图形改动后重新运行：
//   node desktop/scripts/make-assets.mjs
// 图标按 app/favicon.ico 的图形重绘成矢量，用来得到安装包和高分屏需要的大尺寸。
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(desktop, "..", "package.json"));
const sharp = require("sharp");
const assets = path.join(desktop, "assets");
fs.mkdirSync(assets, { recursive: true });

const mark = `
  <rect x="1" y="1" width="62" height="62" rx="12" fill="#2563eb"/>
  <path d="M43 1h6.5v14.5l-3.25-3-3.25 3z" fill="#bfdbfe"/>
  <path d="M16 42V22h6.5L32.5 33l10-11H49v20h-6V31.2L32.5 42.4 22 31.2V42z" fill="#ffffff"/>`;
const iconSvg = size => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${mark}</svg>`);
const png = size => sharp(iconSvg(size)).png().toBuffer();

// ICO：256 像素用 PNG，小尺寸用位图，兼容资源管理器和安装器。
async function ico(sizes) {
  const entries = [];
  for (const size of sizes) {
    if (size === 256) { entries.push({ size, data: await png(256) }); continue; }
    const { data } = await sharp(iconSvg(size)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0); header.writeInt32LE(size, 4); header.writeInt32LE(size * 2, 8);
    header.writeUInt16LE(1, 12); header.writeUInt16LE(32, 14);
    const pixels = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const from = ((size - 1 - y) * size + x) * 4, to = (y * size + x) * 4;
        pixels[to] = data[from + 2]; pixels[to + 1] = data[from + 1]; pixels[to + 2] = data[from]; pixels[to + 3] = data[from + 3];
      }
    }
    const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
    entries.push({ size, data: Buffer.concat([header, pixels, mask]) });
  }
  const directory = Buffer.alloc(6 + entries.length * 16);
  directory.writeUInt16LE(1, 2); directory.writeUInt16LE(entries.length, 4);
  let offset = directory.length;
  entries.forEach((entry, index) => {
    const at = 6 + index * 16;
    directory[at] = entry.size % 256; directory[at + 1] = entry.size % 256;
    directory.writeUInt16LE(1, at + 4); directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(entry.data.length, at + 8); directory.writeUInt32LE(offset, at + 12);
    offset += entry.data.length;
  });
  return Buffer.concat([directory, ...entries.map(entry => entry.data)]);
}

async function icns() {
  const chunks = [];
  for (const [type, size] of [["ic11", 32], ["ic12", 64], ["ic07", 128], ["ic13", 256], ["ic08", 256], ["ic14", 512], ["ic09", 512], ["ic10", 1024]]) {
    const data = await png(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, "ascii"); head.writeUInt32BE(data.length + 8, 4);
    chunks.push(head, data);
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write("icns", 0, "ascii"); head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

// NSIS 安装界面只接受 24 位 BMP。按两倍尺寸输出，安装器会缩放到实际大小，高分屏上不发虚。
async function bmp(svg, baseWidth, baseHeight) {
  const width = baseWidth * 2, height = baseHeight * 2;
  const { data } = await sharp(Buffer.from(svg), { density: 144 }).resize(width, height).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rowSize = Math.ceil(width * 3 / 4) * 4;
  const out = Buffer.alloc(54 + rowSize * height);
  out.write("BM", 0, "ascii"); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(width, 18); out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28); out.writeUInt32LE(rowSize * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = ((height - 1 - y) * width + x) * 3, to = 54 + y * rowSize + x * 3;
      out[to] = data[from + 2]; out[to + 1] = data[from + 1]; out[to + 2] = data[from];
    }
  }
  return out;
}

const font = "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Segoe UI', sans-serif";
// 欢迎页和完成页左侧的图片：沿用应用侧栏的浅色底、图标和名称。
const sidebar = `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <rect width="164" height="314" fill="#f7f9fc"/>
  <rect x="163" width="1" height="314" fill="#d5dfec"/>
  <g transform="translate(24 40) scale(0.875)">${mark}</g>
  <text x="24" y="132" font-family="${font}" font-size="24" font-weight="700" fill="#0f172a" letter-spacing="-0.5">MNotes</text>
  <text x="24" y="156" font-family="${font}" font-size="12" fill="#475569">学习笔记与 AI 助手</text>
  <text x="24" y="282" font-family="${font}" font-size="10.5" fill="#64748b">笔记保存在这台电脑上</text>
</svg>`;
// 其余页面右上角的小图。
const header = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
  <rect width="150" height="57" fill="#ffffff"/>
  <g transform="translate(104 11) scale(0.547)">${mark}</g>
</svg>`;

fs.writeFileSync(path.join(assets, "icon.ico"), await ico([16, 24, 32, 48, 64, 128, 256]));
fs.writeFileSync(path.join(assets, "icon.icns"), await icns());
fs.writeFileSync(path.join(assets, "icon.png"), await png(512));
fs.writeFileSync(path.join(assets, "installer-sidebar.bmp"), await bmp(sidebar, 164, 314));
fs.writeFileSync(path.join(assets, "installer-header.bmp"), await bmp(header, 150, 57));
console.log(fs.readdirSync(assets).join(", "));
