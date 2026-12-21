import fs from 'node:fs/promises';
import path from 'node:path';
import {readJson,writeJson,copyTree,walk,safePath,exists} from './files.mjs';
import crypto from 'node:crypto';
import {resolveSdk,inspectSdk} from './sdk-discovery.mjs';

async function treeHash(root){const digest=crypto.createHash('sha256');for await(const rel of walk(root)){digest.update(rel);digest.update(await fs.readFile(path.join(root,rel)));}return digest.digest('hex');}
export async function installSdk({root,source,scan,jobDir,signal,onProgress,resolution,registeredProjects}){
  resolution=resolution||await resolveSdk({root,source,registeredProjects});
  if(resolution.status!=='ready')throw new Error(resolution.message);
  source=resolution.core.path;
  const pkg=await inspectSdk(source);if(!pkg?.complete)throw new Error('官方 TTSDK 核心库已变化或不完整，请重新识别目录');
  if(resolution.origin==='current-project')return null;
  const relative=scan.sdks[0]?.path||'Assets/Plugins/ByteGame/com.bytedance.starksdk';
  if(!/^(Assets\/.+|Packages\/[^/]+)$/.test(relative))throw new Error('SDK 目标必须位于验证副本 Assets 或嵌入式 Packages 内');
  const target=await safePath(root,relative);if(source===target)return null;
  const fingerprint=await treeHash(source);
  if(await exists(target)&&await treeHash(target)===fingerprint)return null;
  const staging=path.join(jobDir,'sdk-staging'),backup=path.join(jobDir,'sdk-before');
  await copyTree(source,staging,{signal,onProgress});signal?.throwIfAborted();
  if(await treeHash(staging)!==fingerprint||!(await inspectSdk(staging))?.complete)throw new Error('SDK 复制校验失败');
  const hadPrevious=await exists(target);
  const record={target:relative,source,version:pkg.version,origin:resolution.origin,requestedPath:resolution.requestedPath,hadPrevious,after:fingerprint,state:'prepared'};
  await writeJson(path.join(jobDir,'sdk-transaction.json'),record);
  if(hadPrevious)await fs.rename(target,backup);else await fs.mkdir(path.dirname(target),{recursive:true});
  try{await fs.rename(staging,target);record.state='applied';await writeJson(path.join(jobDir,'sdk-transaction.json'),record);}
  catch(error){if(hadPrevious&&!await exists(target))await fs.rename(backup,target);throw error;}
  return record;
}
export async function rollbackSdk(root,jobDir){
  const file=path.join(jobDir,'sdk-transaction.json'),record=await readJson(file);
  if(!record||record.state!=='applied')throw new Error('没有可回退的 SDK 事务');
  const target=await safePath(root,record.target);
  if(await treeHash(target)!==record.after)throw new Error('SDK 在安装后又被修改，保留当前内容');
  // Only a validated child path of an owned verification project can be removed.
  if(!/^(Assets\/.+|Packages\/[^/]+)$/.test(record.target))throw new Error('SDK 回退路径不合法');
  await fs.rm(target,{recursive:true,force:true});
  if(record.hadPrevious)await fs.rename(path.join(jobDir,'sdk-before'),target);
  record.state='rolled-back';await writeJson(file,record);return record;
}
