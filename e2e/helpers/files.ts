import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { crc32 } from "node:zlib";
import { unzipSync, zipSync } from "fflate";

/**
 * 资料按内容去重。共用实例中已有同名示例文件，测试用文件需带唯一内容。
 * PDF 在文件末尾追加注释；PPTX 增加一个不被引用的说明文件。
 */
export async function uniqueFixture(name: string, tag: string = randomUUID()) {
  const buffer = await readFile(resolve("e2e/fixtures", name));
  if (name.endsWith(".pptx") && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    const files = unzipSync(buffer);
    files["docProps/solvemate-e2e.txt"] = Buffer.from(tag);
    return Buffer.from(zipSync(files));
  }
  return Buffer.concat([buffer, Buffer.from(`\n% ${tag}\n`)]);
}

/** 在 PNG 的 IEND 前插入带唯一标记的 tEXt 块，图片内容不变、文件哈希不同。 */
export async function uniquePng(path: string, tag: string = randomUUID()) {
  const buffer = await readFile(resolve(path));
  const body = Buffer.concat([Buffer.from("tEXt"), Buffer.from(`e2e\0${tag}`)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const end = buffer.length - 12;
  return Buffer.concat([
    buffer.subarray(0, end),
    length,
    body,
    crc,
    buffer.subarray(end),
  ]);
}
