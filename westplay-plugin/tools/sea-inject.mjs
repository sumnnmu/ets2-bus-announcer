// @ts-check
/**
 * 把 Node SEA blob 注入到 node.exe 副本（Windows PE），使复制出的 exe 自带脚本。
 * 这是 postject 在 Windows 上所做的事（RT_RCDATA 资源 NODE_SEA_BLOB + 翻转 SEA fuse），
 * 这里用纯 Node 实现，打包不需要联网安装额外依赖。
 *
 * 流程：
 *   1. 解析现有 .rsrc 资源树，加入 type=10(RCDATA) / name=NODE_SEA_BLOB / lang=1033 的数据；
 *   2. 把整棵资源树序列化到新的只读数据节 `.seares`，追加到文件末尾；
 *   3. 更新 PE 头（节数、SizeOfImage、资源数据目录、清掉旧签名目录、重算校验和）；
 *   4. 把 `NODE_SEA_FUSE_...:0` 改成 `:1`，Node 启动时据此启用 SEA。
 */

import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { buildIconGroup } from './build-icon.mjs';

const alignUp = (/** @type {number} */ value, /** @type {number} */ align) =>
  Math.ceil(value / align) * align;

/** 可增长的写入缓冲区。 */
class Out {
  constructor() {
    /** @type {Buffer} */
    this.buf = Buffer.alloc(1 << 18);
    this.len = 0;
  }
  /** @param {number} n */
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < this.len + n) cap *= 2;
    const next = Buffer.alloc(cap);
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
  /**
   * @param {number} n
   * @param {number} [align]
   */
  alloc(n, align = 1) {
    const off = alignUp(this.len, align);
    this.ensure(off + n - this.len);
    this.buf.fill(0, this.len, off + n);
    this.len = off + n;
    return off;
  }
}

/**
 * @param {Buffer} buf
 * @returns {{
 *   peOff: number, coff: number, opt: number, optSize: number, pe32plus: boolean,
 *   sectionAlignment: number, fileAlignment: number, sizeOfHeaders: number,
 *   checksumOff: number, sizeOfImageOff: number, numSectionsOff: number,
 *   dataDirOff: number, secTableOff: number,
 *   sections: {name: string, vaddr: number, vsize: number, roff: number, rsize: number}[],
 * }}
 */
function parsePe(buf) {
  const peOff = buf.readUInt32LE(0x3c);
  if (buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') throw new Error('不是有效的 PE 文件');
  const coff = peOff + 4;
  const numSectionsOff = coff + 2;
  const optSize = buf.readUInt16LE(coff + 16);
  const opt = coff + 20;
  const pe32plus = buf.readUInt16LE(opt) === 0x20b;
  const sectionAlignment = buf.readUInt32LE(opt + 32);
  const fileAlignment = buf.readUInt32LE(opt + 36);
  const sizeOfImageOff = opt + 56;
  const sizeOfHeaders = buf.readUInt32LE(opt + 60);
  const checksumOff = opt + 64;
  const dataDirOff = opt + (pe32plus ? 112 : 96);
  const secTableOff = opt + optSize;
  const count = buf.readUInt16LE(numSectionsOff);
  const sections = [];
  for (let i = 0; i < count; i += 1) {
    const o = secTableOff + i * 40;
    sections.push({
      name: buf.toString('ascii', o, o + 8).replace(/\0+$/, ''),
      vsize: buf.readUInt32LE(o + 8),
      vaddr: buf.readUInt32LE(o + 12),
      rsize: buf.readUInt32LE(o + 16),
      roff: buf.readUInt32LE(o + 20),
    });
  }
  return {
    peOff,
    coff,
    opt,
    optSize,
    pe32plus,
    sectionAlignment,
    fileAlignment,
    sizeOfHeaders,
    checksumOff,
    sizeOfImageOff,
    numSectionsOff,
    dataDirOff,
    secTableOff,
    sections,
  };
}

/**
 * @param {Buffer} buf
 * @param {{vaddr: number, vsize: number, roff: number, rsize: number}[]} sections
 * @param {number} rva
 */
function rvaToOffset(buf, sections, rva) {
  for (const sec of sections) {
    const span = Math.max(sec.vsize, sec.rsize);
    if (rva >= sec.vaddr && rva < sec.vaddr + span) return sec.roff + (rva - sec.vaddr);
  }
  return buf.length - 1;
}

/**
 * @typedef {{key: number | string, dir: ResNode}} ResDirEntry
 * @typedef {{key: number | string, data: Buffer, codepage: number}} ResDataEntry
 * @typedef {{named: any[], ids: any[]}} ResNode
 */

/**
 * 解析资源树（参数/返回值见 ResNode；data 在叶子上）。
 * @param {Buffer} buf
 * @param {{vsize: number, vaddr: number, roff: number, rsize: number}[]} sections
 * @param {number} baseOff 资源节文件偏移
 * @param {number} dirOff 相对资源节起点的目录偏移
 * @returns {ResNode}
 */
function parseResDir(buf, sections, baseOff, dirOff) {
  const o = baseOff + dirOff;
  const namedCount = buf.readUInt16LE(o + 12);
  const idCount = buf.readUInt16LE(o + 14);
  /** @type {any} */
  const node = { named: [], ids: [] };
  let e = o + 16;
  for (let i = 0; i < namedCount + idCount; i += 1) {
    const nameOrId = buf.readUInt32LE(e);
    const target = buf.readUInt32LE(e + 4);
    /** @type {number | string} */
    let key;
    if (nameOrId & 0x80000000) {
      const noff = baseOff + (nameOrId & 0x7fffffff);
      const chars = buf.readUInt16LE(noff);
      key = buf.toString('utf16le', noff + 2, noff + 2 + chars * 2);
    } else {
      key = nameOrId;
    }
    /** @type {any} */
    let entry;
    if (target & 0x80000000) {
      entry = { key, dir: parseResDir(buf, sections, baseOff, target & 0x7fffffff) };
    } else {
      const doff = baseOff + target;
      const rva = buf.readUInt32LE(doff);
      const size = buf.readUInt32LE(doff + 4);
      const codepage = buf.readUInt32LE(doff + 8);
      entry = { key, data: readRva(buf, sections, rva, size), codepage };
    }
    if (i < namedCount) node.named.push(entry);
    else node.ids.push(entry);
    e += 8;
  }
  return node;
}

/**
 * @param {Buffer} buf
 * @param {{vsize: number, vaddr: number, roff: number, rsize: number}[]} sections
 * @param {number} rva
 * @param {number} size
 */
function readRva(buf, sections, rva, size) {
  if (size <= 0 || rva <= 0) return Buffer.alloc(0);
  for (const sec of sections) {
    const span = Math.max(sec.vsize, sec.rsize);
    if (rva >= sec.vaddr && rva + size <= sec.vaddr + span) {
      const off = sec.roff + (rva - sec.vaddr);
      return Buffer.from(buf.subarray(off, off + size));
    }
  }
  return Buffer.alloc(0);
}

/**
 * 把资源树写进新资源节（相对节起点的偏移）；返回整节 Buffer。
 * @param {ResNode} root
 * @param {number} newSectionRva
 */
function buildResourceSection(root, newSectionRva) {
  const out = new Out();
  /** @param {Buffer} data @param {number} codepage */
  const writeDataEntry = (data, codepage) => {
    const dataOff = out.alloc(data.length, 8);
    data.copy(out.buf, dataOff);
    const deOff = out.alloc(16, 4);
    const b = out.buf;
    b.writeUInt32LE(newSectionRva + dataOff, deOff);
    b.writeUInt32LE(data.length, deOff + 4);
    b.writeUInt32LE(codepage || 0, deOff + 8);
    b.writeUInt32LE(0, deOff + 12);
    return deOff;
  };
  /** @param {ResNode} node */
  const writeDir = (node) => {
    const named = [...node.named].sort((a, b) =>
      String(a.key).toUpperCase() < String(b.key).toUpperCase() ? -1 : 1,
    );
    const ids = [...node.ids].sort((a, b) => Number(a.key) - Number(b.key));
    const dirOff = out.alloc(16 + (named.length + ids.length) * 8, 4);
    out.buf.writeUInt16LE(named.length, dirOff + 12);
    out.buf.writeUInt16LE(ids.length, dirOff + 14);
    let e = dirOff + 16;
    /** @param {ResDirEntry | ResDataEntry} entry @param {boolean} isNamed */
    const writeEntry = (entry, isNamed) => {
      const entryOff = e;
      e += 8;
      /** @type {number} */
      let nameField;
      if (isNamed) {
        const key = String(entry.key);
        const sOff = out.alloc(2 + key.length * 2, 2);
        out.buf.writeUInt16LE(key.length, sOff);
        out.buf.write(key, sOff + 2, key.length * 2, 'utf16le');
        nameField = 0x80000000 | sOff;
      } else {
        nameField = Number(entry.key) >>> 0;
      }
      const anyEntry = /** @type {any} */ (entry);
      const target = anyEntry.dir
        ? 0x80000000 | writeDir(anyEntry.dir)
        : writeDataEntry(anyEntry.data, anyEntry.codepage);
      out.buf.writeUInt32LE(nameField >>> 0, entryOff);
      out.buf.writeUInt32LE(target >>> 0, entryOff + 4);
    };
    for (const entry of named) writeEntry(/** @type {any} */ (entry), true);
    for (const entry of ids) writeEntry(/** @type {any} */ (entry), false);
    return dirOff;
  };
  writeDir(root);
  return Buffer.from(out.buf.subarray(0, out.len));
}

/** @param {Buffer} buf @param {number} checksumOff */
function updateChecksum(buf, checksumOff) {
  let sum = 0;
  for (let i = 0; i < buf.length; i += 2) {
    if (i === checksumOff || i === checksumOff + 2) continue;
    const word = buf[i] | ((i + 1 < buf.length ? buf[i + 1] : 0) << 8);
    sum += word;
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  sum = (sum + buf.length) >>> 0;
  buf.writeUInt32LE(sum, checksumOff);
}

const FUSE_PREFIX = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/**
 * 复制 node 可执行文件并注入 SEA blob；可同时把图标资源替换为自定义图标。
 * @param {{ nodeExe: string, blob: Buffer, outFile: string, icons?: ReturnType<typeof import('./build-icon.mjs').makeIconImages> }} options
 */
export async function buildSeaExecutable({ nodeExe, blob, outFile, icons }) {
  await copyFile(nodeExe, outFile);
  const buf = await readFile(outFile);
  const pe = parsePe(buf);

  // 解析旧 .rsrc 数据目录（index 2）
  const rsrcRva = buf.readUInt32LE(pe.dataDirOff + 16);
  const rsrcSize = buf.readUInt32LE(pe.dataDirOff + 20);
  if (!rsrcRva || !rsrcSize) throw new Error('node.exe 没有资源节，无法注入 SEA blob');
  const rsrcOff = rvaToOffset(buf, pe.sections, rsrcRva);
  const root = parseResDir(buf, pe.sections, rsrcOff, 0);

  // 可选：替换 RT_ICON(3) / RT_GROUP_ICON(14)，避免 exe 显示 Node 的绿色六边形图标
  if (Array.isArray(icons) && icons.length > 0) {
    root.ids = root.ids.filter((/** @type {any} */ e) => e.key !== 3 && e.key !== 14);
    root.ids.push({
      key: 3,
      dir: {
        named: [],
        ids: icons.map((icon) => ({
          key: icon.id,
          dir: { named: [], ids: [{ key: 1033, data: icon.data, codepage: 0 }] },
        })),
      },
    });
    root.ids.push({
      key: 14,
      dir: {
        named: [],
        ids: [
          {
            key: 1,
            dir: { named: [], ids: [{ key: 1033, data: buildIconGroup(icons), codepage: 0 }] },
          },
        ],
      },
    });
  }

  // 挂到 RCDATA(10) / NODE_SEA_BLOB / lang 1033
  /** @type {any} */
  let rdata = root.ids.find((/** @type {any} */ e) => e.key === 10);
  if (!rdata) {
    rdata = { key: 10, dir: { named: [], ids: [] } };
    root.ids.push(rdata);
  }
  const blobData = Buffer.from(blob);
  /** @type {any} */
  const existing = rdata.dir.named.find((/** @type {any} */ e) => e.key === 'NODE_SEA_BLOB');
  const leaf = { key: 1033, data: blobData, codepage: 0 };
  if (existing) {
    existing.dir.ids = [leaf];
  } else {
    rdata.dir.named.push({ key: 'NODE_SEA_BLOB', dir: { named: [], ids: [leaf] } });
  }

  const maxEnd = Math.max(...pe.sections.map((s) => s.vaddr + s.vsize));
  const newSectionRva = alignUp(maxEnd, pe.sectionAlignment);
  const resBuf = buildResourceSection(root, newSectionRva);

  const numSections = pe.sections.length;
  const newHeaderOff = pe.secTableOff + numSections * 40;
  if (newHeaderOff + 40 > pe.sizeOfHeaders || newHeaderOff + 40 > pe.sections[0].roff) {
    throw new Error('PE 头没有空间放新节头');
  }
  const newRaw = alignUp(buf.length, pe.fileAlignment);
  const rawPadded = alignUp(resBuf.length, pe.fileAlignment);
  const out = Buffer.alloc(newRaw + rawPadded);
  buf.copy(out, 0);
  resBuf.copy(out, newRaw);

  // 新节头
  out.write('.seares\0', newHeaderOff, 7, 'ascii');
  out.writeUInt32LE(resBuf.length, newHeaderOff + 8);
  out.writeUInt32LE(newSectionRva, newHeaderOff + 12);
  out.writeUInt32LE(rawPadded, newHeaderOff + 16);
  out.writeUInt32LE(newRaw, newHeaderOff + 20);
  out.writeUInt32LE(0x40000040, newHeaderOff + 36); // 已初始化数据 | 只读

  out.writeUInt16LE(numSections + 1, pe.numSectionsOff);
  out.writeUInt32LE(alignUp(newSectionRva + resBuf.length, pe.sectionAlignment), pe.sizeOfImageOff);
  out.writeUInt32LE(newSectionRva, pe.dataDirOff + 16);
  out.writeUInt32LE(resBuf.length, pe.dataDirOff + 20);
  // 清掉 Authenticode 签名目录（修改后旧签名必然无效，避免加载器按旧签名校验）
  out.writeUInt32LE(0, pe.dataDirOff + 4 * 8);
  out.writeUInt32LE(0, pe.dataDirOff + 4 * 8 + 4);

  // 翻转 SEA fuse：...:0 → ...:1
  const fuseNeedle = Buffer.from(`${FUSE_PREFIX}:0`, 'ascii');
  const fuseAt = out.indexOf(fuseNeedle);
  if (fuseAt < 0) throw new Error('node.exe 里找不到 SEA fuse 标识');
  out[fuseAt + fuseNeedle.length - 1] = '1'.charCodeAt(0);

  updateChecksum(out, pe.checksumOff);
  await writeFile(outFile, out);
  return { bytes: out.length, resourceBytes: resBuf.length };
}

/** 仅用于自检/排查。 @param {string} file */
export function peInfo(file) {
  const buf = readFileSync(file);
  const pe = parsePe(buf);
  return { size: buf.length, ...pe };
}
