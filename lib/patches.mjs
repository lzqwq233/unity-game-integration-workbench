import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {safePath,hash,writeJson,readJson} from './files.mjs';

export function allowedPatch(file) {
  return /^(Assets\/.+\.(cs|jslib|asmdef|json|unity|prefab|asset)|ProjectSettings\/(ProjectSettings|QualitySettings)\.asset)$/.test(file)
    && !/^Assets\/(GameWorkbench|Plugins\/ByteGame)\//.test(file)
    && !/^Assets\/Editor\/(DouyinIntegrationChecks|DouyinIntegrationTools|.*Regression|.*Validation|.*Tests)\.cs$/.test(file)
    && !/(^|\/)\.\.?($|\/)/.test(file);
}
export async function applyPatches(root, patches, historyDir, {ai=false}={}) {
  if(!Array.isArray(patches)||patches.length>30)throw new Error('补丁数量不合法');
  const prepared=[],seen=new Set();
  for(const patch of patches){
    if(ai&&!allowedPatch(patch.path))throw new Error(`AI 不允许修改此文件：${patch.path}`);
    if(seen.has(patch.path))throw new Error(`同一事务中不能重复修改文件：${patch.path}`);seen.add(patch.path);
    const file=await safePath(root,patch.path),original=await fs.readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    let changed;
    if('content'in patch) {if(ai)throw new Error('AI 必须提供精确替换补丁');changed=patch.content;}
    else {
      if(typeof patch.before!=='string'||typeof patch.after!=='string')throw new Error('补丁必须包含 before 和 after');
      if(original===null&&patch.before===''&&/\.cs$/.test(patch.path))changed=patch.after;
      else {
        if(!patch.before||original===null||original.split(patch.before).length!==2)throw new Error(`补丁上下文不唯一或已变化：${patch.path}`);
        changed=original.replace(patch.before,()=>patch.after);
      }
    }
    if(Buffer.byteLength(changed)>8000000)throw new Error('补丁文件超过 8 MB');
    if(original!==changed)prepared.push({path:patch.path,file,original,changed,reason:patch.reason||''});
  }
  const id=crypto.randomUUID(),folder=path.join(historyDir,id);
  const record={id,time:new Date().toISOString(),state:'prepared',files:prepared.map(p=>({path:p.path,before:p.original===null?null:hash(p.original),after:hash(p.changed),reason:p.reason}))};
  await fs.mkdir(folder,{recursive:true});
  for(let i=0;i<prepared.length;i++)if(prepared[i].original!==null)await fs.writeFile(path.join(folder,`${i}.before`),prepared[i].original);
  await writeJson(path.join(folder,'transaction.json'),record);
  try {
    for(const p of prepared){await fs.mkdir(path.dirname(p.file),{recursive:true});await fs.writeFile(p.file,p.changed);}
    record.state='applied';await writeJson(path.join(folder,'transaction.json'),record);
  }catch(error){
    for(const p of prepared){if(p.original===null)await fs.rm(p.file,{force:true});else await fs.writeFile(p.file,p.original);}
    record.state='rolled-back';await writeJson(path.join(folder,'transaction.json'),record);throw error;
  }
  return record;
}
export async function rollback(root,historyDir,id){
  if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('无效事务 ID');
  const folder=path.join(historyDir,id),record=await readJson(path.join(folder,'transaction.json'));
  if(!record||record.state!=='applied')throw new Error('没有可回退的事务');
  for(const entry of record.files){const file=await safePath(root,entry.path);if(hash(await fs.readFile(file,'utf8'))!==entry.after)throw new Error(`文件在修改后又有变化，保留当前内容：${entry.path}`);}
  for(let i=0;i<record.files.length;i++){const entry=record.files[i],file=await safePath(root,entry.path);if(entry.before===null)await fs.rm(file,{force:true});else await fs.writeFile(file,await fs.readFile(path.join(folder,`${i}.before`)));}
  record.state='rolled-back';await writeJson(path.join(folder,'transaction.json'),record);return record;
}
