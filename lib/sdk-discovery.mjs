import fs from 'node:fs/promises';
import path from 'node:path';
import {exists,readJson} from './files.mjs';

const packageName='com.bytedance.starksdk';
const ignored=new Set(['Library','Temp','Logs','obj','node_modules','.git','Builds','UserSettings']);
export const isIntegrationScript=text=>/using\s+TTSDK\b|\bclass\s+(DYADSS|TTInit|TTRecomandManager|DouyinGameConfig|DouyinConfig)\b/.test(text);

// These are installation checks, not a claim that Unity compilation has passed.
export async function inspectSdk(root){
  const pkg=await readJson(path.join(root,'package.json')).catch(()=>null);
  if(pkg?.name!==packageName)return null;
  const required=[['ttsdk.dll',false],['Editor',true],['WebGL',true]],missing=[];
  for(const [name,directory]of required){const stat=await fs.lstat(path.join(root,name)).catch(()=>null);if(!stat||stat.isSymbolicLink()||(directory?!stat.isDirectory():!stat.isFile()||!stat.size))missing.push(name);}
  return {path:path.resolve(root),version:pkg.version||'未知',complete:!missing.length,missing};
}

export async function discoverSdks(directory,{integrations=false}={}){
  const cores=[],scripts=[];let count=0;
  async function visit(folder){
    const stat=await fs.lstat(folder).catch(()=>null);if(!stat?.isDirectory()||stat.isSymbolicLink())return;
    if(++count>50000)throw new Error('目录过大，请选择 Unity 工程、抖音接入目录或 SDK 目录');
    const core=await inspectSdk(folder);if(core){cores.push(core);return;}
    const entries=await fs.readdir(folder,{withFileTypes:true});
    // Never descend into a project's Library, build outputs, or sibling projects.
    const project=entries.some(e=>e.isDirectory()&&e.name==='Assets')&&entries.some(e=>e.isDirectory()&&e.name==='ProjectSettings');
    for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
      if(entry.isSymbolicLink())continue;
      if(entry.isDirectory()){
        if(ignored.has(entry.name)||project&&!['Assets','Packages'].includes(entry.name))continue;
        await visit(path.join(folder,entry.name));
      }else if(integrations&&entry.isFile()&&entry.name.endsWith('.cs')){
        const file=path.join(folder,entry.name),stat=await fs.stat(file);
        if(stat.size<2000000&&isIntegrationScript(await fs.readFile(file,'utf8')))scripts.push(file);
      }
    }
  }
  await visit(path.resolve(directory));return {cores,integrationDirs:[...new Set(scripts.map(file=>path.dirname(file)))]};
}

async function owningProject(directory){
  let cursor=path.resolve(directory);
  while(true){
    if(await exists(path.join(cursor,'Assets'))&&await exists(path.join(cursor,'ProjectSettings')))return cursor;
    const parent=path.dirname(cursor);if(parent===cursor)return null;cursor=parent;
  }
}

export async function resolveSdk({source,root,registeredProjects=[]}){
  const requestedPath=source?path.resolve(source):null;
  const result={requestedPath,status:'missing',core:null,integrationDirs:[],candidates:[],message:''};
  const choose=(cores,origin)=>{
    const valid=cores.filter(c=>c.complete);result.candidates=cores;
    if(valid.length>1){result.status='ambiguous';result.message='找到多个官方核心库，请直接选择要使用的 SDK 包根目录：'+valid.map(c=>`${c.path}（${c.version}）`).join('；');return true;}
    if(valid.length===1){result.status='ready';result.core=valid[0];result.origin=origin;result.message=`已识别${result.integrationDirs.length?'抖音接入脚本；':''}官方核心库 ${valid[0].version}。${origin==='registered-project'?'将从已登记项目补齐到验证副本：':'核心库来源：'}${valid[0].path}`;return true;}
    if(cores.length){result.message='已找到官方 SDK 包，但文件不完整：'+cores.map(c=>`${c.path} 缺少 ${c.missing.join('、')}`).join('；');return true;}
    return false;
  };
  if(requestedPath){
    const stat=await fs.stat(requestedPath).catch(()=>null);
    if(!stat?.isDirectory()){result.status='invalid';result.message='来源目录不存在或不是文件夹，请重新选择';return result;}
    let selected=requestedPath;
    // A common distribution places the integration scripts in 抖音/Src.
    if(path.basename(selected).toLowerCase()==='src')selected=path.dirname(selected);
    const direct=await discoverSdks(selected,{integrations:true});result.integrationDirs=direct.integrationDirs;
    if(choose(direct.cores,'selected-directory'))return result;
    const project=await owningProject(requestedPath);
    if(project){
      const nearby=await discoverSdks(project);if(choose(nearby.cores,'source-project'))return result;
    }
    if(!result.integrationDirs.length){result.status='invalid';result.message='未找到 TTSDK 核心库或抖音接入脚本，请选择工程目录、Assets\\抖音、Src 或官方 SDK 包目录';return result;}
  }
  if(root){
    const current=await discoverSdks(root,{integrations:!source});
    if(!source)result.integrationDirs=current.integrationDirs;
    if(choose(current.cores,'current-project'))return result;
  }
  // Restrict reuse to explicitly registered projects; never search the whole disk.
  const reusable=[],seen=new Set();
  for(const project of registeredProjects){
    const folder=await exists(project.sourcePath)?project.sourcePath:project.managedPath;
    if(!folder)continue;
    for(const core of (await discoverSdks(folder)).cores){
      if(!core.complete)continue;
      const identity=(await fs.realpath(core.path)).toLowerCase();if(seen.has(identity))continue;seen.add(identity);
      reusable.push({...core,projectName:project.name,projectId:project.id});
    }
  }
  if(choose(reusable,'registered-project'))return result;
  result.message=result.integrationDirs.length?'已识别抖音接入脚本，但缺少官方核心库（package.json、ttsdk.dll、Editor、WebGL）；请另选完整官方 SDK 目录，或登记含完整 SDK 的项目。':'未找到完整官方 TTSDK 核心库，请选择 SDK 来源目录';
  return result;
}
