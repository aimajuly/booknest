// 生成最小 RAR4 存储格式（method 0x30，不加密）的测试夹具，用于 CBR 回归。
import { crc32 } from 'node:zlib';

function header(type, body) {
  const checksum = crc32(Buffer.concat([Buffer.from([type]), body])) & 0xffff;
  const head = Buffer.alloc(2);
  head.writeUInt16LE(checksum, 0);
  return Buffer.concat([head, Buffer.from([type]), body]);
}

function fileBlock(name, data) {
  const nameBuffer = Buffer.from(name, 'latin1');
  const body = Buffer.alloc(30 + nameBuffer.length);
  let offset = 0;
  body.writeUInt16LE(0x8020, offset); offset += 2; // LONG_BLOCK | 0x20
  const headSizeOffset = offset; offset += 2;
  body.writeUInt32LE(data.length, offset); offset += 4; // PACK_SIZE
  body.writeUInt32LE(data.length, offset); offset += 4; // UNP_SIZE
  body.writeUInt8(2, offset); offset += 1; // HOST_OS: Win32
  body.writeUInt32LE(crc32(data) >>> 0, offset); offset += 4; // FILE_CRC
  body.writeUInt32LE(0x5a4a6c3a, offset); offset += 4; // FTIME
  body.writeUInt8(20, offset); offset += 1; // UNP_VER 2.0
  body.writeUInt8(0x30, offset); offset += 1; // METHOD: store
  body.writeUInt16LE(nameBuffer.length, offset); offset += 2;
  body.writeUInt32LE(0x20, offset); offset += 4; // ATTR
  nameBuffer.copy(body, offset);
  body.writeUInt16LE(3 + body.length, headSizeOffset);
  return Buffer.concat([header(0x74, body), data]);
}

export function buildRar(entries = []) {
  const marker = Buffer.from('526172211a0700', 'hex');
  const main = Buffer.concat([Buffer.from([0xcf, 0x90, 0x73, 0x00, 0x00, 0x0d, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])]);
  const blocks = (entries || []).map(entry => fileBlock(entry.name, Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '')));
  return Buffer.concat([marker, main, ...blocks]);
}
