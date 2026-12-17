// @ts-check
/**
 * 生成打包 exe 用的多尺寸 Windows 图标（与插件 icon.svg 同一套图形）：
 *   绿色圆角底 + 白色车身 + 两个绿色车窗 + 深色车轮 + 车轴连线。
 * 为什么不用 node.exe 原图标：SEA exe 是 node.exe 的副本，默认带着 Node 的绿色六边形图标，
 * 用户会误以为"需要装 Node"；这里把 RT_ICON / RT_GROUP_ICON 资源替换成插件自己的图标。
 */

import zlib from 'node:zlib';

/** @param {number} value @param {number} lo @param {number} hi */
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

/** 与 icon.svg 对应的图形（viewBox 64×64）。 */
const SHAPES = [
  { kind: 'rrect', x: 2, y: 2, w: 60, h: 60, r: 14, color: [0x16, 0xa3, 0x4a], alpha: 1 },
  { kind: 'rrect', x: 14, y: 18, w: 36, h: 22, r: 4, color: [255, 255, 255], alpha: 0.92 },
  { kind: 'rrect', x: 18, y: 22, w: 12, h: 8, r: 1.5, color: [0x16, 0xa3, 0x4a], alpha: 1 },
  { kind: 'rrect', x: 34, y: 22, w: 12, h: 8, r: 1.5, color: [0x16, 0xa3, 0x4a], alpha: 1 },
  { kind: 'circle', cx: 21, cy: 44, r: 4, color: [0x0f, 0x17, 0x2a], alpha: 1 },
  { kind: 'circle', cx: 43, cy: 44, r: 4, color: [0x0f, 0x17, 0x2a], alpha: 1 },
  { kind: 'capsule', x1: 28, y1: 47, x2: 36, y2: 47, r: 1.25, color: [0x0f, 0x17, 0x2a], alpha: 1 },
];

/** @param {any} shape @param {number} x @param {number} y */
function inside(shape, x, y) {
  if (shape.kind === 'rrect') {
    const dx = Math.abs(x - (shape.x + shape.w / 2)) - (shape.w / 2 - shape.r);
    const dy = Math.abs(y - (shape.y + shape.h / 2)) - (shape.h / 2 - shape.r);
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) <= shape.r;
  }
  if (shape.kind === 'circle') {
    return Math.hypot(x - shape.cx, y - shape.cy) <= shape.r;
  }
  if (shape.kind === 'capsule') {
    const vx = shape.x2 - shape.x1;
    const vy = shape.y2 - shape.y1;
    const len2 = vx * vx + vy * vy || 1;
    const t = clamp(((x - shape.x1) * vx + (y - shape.y1) * vy) / len2, 0, 1);
    return Math.hypot(x - (shape.x1 + vx * t), y - (shape.y1 + vy * t)) <= shape.r;
  }
  return false;
}

/**
 * 渲染指定尺寸的 RGBA 图标（每个像素 4×4 超采样覆盖，结果直通 alpha）。
 * @param {number} size
 */
function renderRgba(size) {
  const scale = size / 64;
  const data = Buffer.alloc(size * size * 4);
  const sub = 4;
  for (const shape of SHAPES) {
    for (let py = 0; py < size; py += 1) {
      for (let px = 0; px < size; px += 1) {
        let hits = 0;
        for (let sy = 0; sy < sub; sy += 1) {
          for (let sx = 0; sx < sub; sx += 1) {
            const x = (px + (sx + 0.5) / sub) / scale;
            const y = (py + (sy + 0.5) / sub) / scale;
            if (inside(shape, x, y)) hits += 1;
          }
        }
        if (hits === 0) continue;
        const srcA = (shape.alpha * hits) / (sub * sub);
        const i = (py * size + px) * 4;
        const dstA = data[i + 3] / 255;
        const outA = srcA + dstA * (1 - srcA);
        for (let c = 0; c < 3; c += 1) {
          const outC = outA > 0 ? (shape.color[c] * srcA + data[i + c] * dstA * (1 - srcA)) / outA : 0;
          data[i + c] = Math.round(outC);
        }
        data[i + 3] = Math.round(outA * 255);
      }
    }
  }
  return data;
}

/** CRC32（PNG 用）。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Buffer} buf */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {string} type @param {Buffer} data */
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** @param {number} size @param {Buffer} rgba */
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 32bpp BGRA DIB（BITMAPINFOHEADER + 像素 + AND 掩码）。 @param {number} size @param {Buffer} rgba */
function encodeDib(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const srcRow = size - 1 - y; // DIB 行自下而上
    for (let x = 0; x < size; x += 1) {
      const s = (srcRow * size + x) * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
    }
  }
  const maskRow = ((Math.ceil(size / 8) + 3) >> 2) << 2;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y += 1) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x += 1) {
      if (rgba[(srcRow * size + x) * 4 + 3] === 0) {
        mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

/** 导出单个 PNG 预览（自检用）。 @param {number} [size] */
export function renderIconPng(size = 256) {
  return encodePng(size, renderRgba(size));
}

/**
 * 生成多尺寸图标条目，供 PE 资源注入使用。
 * 小尺寸用 32bpp DIB，256 用 PNG 压缩，兼容各版本 Windows。
 * @param {number[]} [sizes]
 */
export function makeIconImages(sizes = [16, 24, 32, 48, 64, 128, 256]) {
  return sizes.map((size, index) => {
    const rgba = renderRgba(size);
    const data = size >= 256 ? encodePng(size, rgba) : encodeDib(size, rgba);
    return {
      id: index + 1,
      width: size,
      height: size,
      colorCount: 0,
      reserved: 0,
      planes: 1,
      bitCount: 32,
      data,
    };
  });
}

/**
 * 把图标条目组装成 RT_GROUP_ICON 资源数据（GRPICONDIR + GRPICONDIRENTRY[]）。
 * @param {ReturnType<typeof makeIconImages>} icons
 */
export function buildIconGroup(icons) {
  const dir = Buffer.alloc(6 + icons.length * 14);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(icons.length, 4);
  let off = 6;
  for (const icon of icons) {
    dir[off] = icon.width >= 256 ? 0 : icon.width;
    dir[off + 1] = icon.height >= 256 ? 0 : icon.height;
    dir[off + 2] = icon.colorCount;
    dir[off + 3] = icon.reserved;
    dir.writeUInt16LE(icon.planes, off + 4);
    dir.writeUInt16LE(icon.bitCount, off + 6);
    dir.writeUInt32LE(icon.data.length, off + 8);
    dir.writeUInt16LE(icon.id, off + 12);
    off += 14;
  }
  return dir;
}

/**
 * 组装标准 .ico 文件（自检/留档用）。
 * @param {ReturnType<typeof makeIconImages>} icons
 */
export function buildIcoFile(icons) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(icons.length, 4);
  const entries = [];
  let offset = 6 + icons.length * 16;
  for (const icon of icons) {
    const e = Buffer.alloc(16);
    e[0] = icon.width >= 256 ? 0 : icon.width;
    e[1] = icon.height >= 256 ? 0 : icon.height;
    e[2] = icon.colorCount;
    e[3] = icon.reserved;
    e.writeUInt16LE(icon.planes, 4);
    e.writeUInt16LE(icon.bitCount, 6);
    e.writeUInt32LE(icon.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += icon.data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...icons.map((icon) => icon.data)]);
}
