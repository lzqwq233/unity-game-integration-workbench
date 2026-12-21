import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export const exists = async file => !!(await fs.stat(file).catch(() => null));
export async function readJson(file, fallback = null) {
  try { return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), {recursive:true});
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf8');
  await fs.rename(temp, file);
}
export function within(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || /[:]/.test(relative) || path.isAbsolute(relative)) throw new Error('文件路径必须为项目内相对路径');
  const target = path.resolve(root, relative), rel = path.relative(path.resolve(root), target);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('文件路径超出项目范围');
  return target;
}
export async function safePath(root, relative) {
  const target = within(root, relative);
  let cursor = path.resolve(root);
  if ((await fs.lstat(cursor)).isSymbolicLink()) throw new Error('不允许符号链接项目根目录');
  for (const part of path.relative(cursor, target).split(path.sep)) {
    cursor = path.join(cursor, part);
    const stat = await fs.lstat(cursor).catch(e => { if(e.code==='ENOENT') return null; throw e; });
    if(stat?.isSymbolicLink()) throw new Error('不允许通过符号链接修改文件');
  }
  return target;
}
export async function* walk(root, prefix = '') {
  const entries = await fs.readdir(path.join(root, prefix), {withFileTypes:true});
  for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
    if(entry.isSymbolicLink()) continue;
    const rel = path.posix.join(prefix.replaceAll('\\','/'), entry.name);
    if(entry.isDirectory()) yield* walk(root,rel); else if(entry.isFile()) yield rel;
  }
}
export async function projectFingerprint(root) {
  const digest = crypto.createHash('sha256');
  for(const dir of ['Assets','Packages','ProjectSettings']) {
    if(!await exists(path.join(root,dir))) continue;
    for await(const rel of walk(path.join(root,dir))) {
      const file=path.join(root,dir,rel), stat=await fs.stat(file);
      digest.update(`${dir}/${rel}:${stat.size}:`);
      // Content hashes prevent stale reports even if timestamps were preserved.
      digest.update(await fs.readFile(file));
    }
  }
  return digest.digest('hex');
}
export async function copyTree(source, destination, {signal, onProgress}={}) {
  if(path.resolve(source)===path.resolve(destination)) throw new Error('源目录与目标目录相同');
  await fs.mkdir(destination,{recursive:true});
  let count=0, bytes=0;
  for await(const rel of walk(source)) {
    signal?.throwIfAborted();
    const src=path.join(source,rel), dest=path.join(destination,rel);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    await fs.copyFile(src,dest); const stat=await fs.stat(src); bytes+=stat.size;
    if(++count%250===0) onProgress?.({count,bytes});
  }
  return {count,bytes};
}
