import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {installSdk,rollbackSdk} from '../lib/sdk.mjs';
import {writeJson} from '../lib/files.mjs';
import {resolveSdk} from '../lib/sdk-discovery.mjs';
import {scanProject} from '../lib/scanner.mjs';

async function fixture(t){
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'gwb-sdk-detect-'));t.after(()=>fs.rm(base,{force:true,recursive:true}));return base;
}
async function core(folder,version='6.7.3'){
  await writeJson(path.join(folder,'package.json'),{name:'com.bytedance.starksdk',version});
  await fs.mkdir(path.join(folder,'Editor'),{recursive:true});await fs.mkdir(path.join(folder,'WebGL'),{recursive:true});
  await fs.writeFile(path.join(folder,'ttsdk.dll'),Buffer.from([0,1,2,255]));
  await fs.writeFile(path.join(folder,'Editor/Build.cs'),'// editor');await fs.writeFile(path.join(folder,'WebGL/bridge.jslib'),'// bridge');
}
async function project(folder,{sdk=false}={}){
  await fs.mkdir(path.join(folder,'Assets/抖音/Src'),{recursive:true});await fs.mkdir(path.join(folder,'ProjectSettings'),{recursive:true});await fs.mkdir(path.join(folder,'Packages'),{recursive:true});
  await fs.writeFile(path.join(folder,'Assets/抖音/Src/DYADSS.cs'),'using TTSDK; public class DYADSS {}');
  if(sdk)await core(path.join(folder,'Assets/Plugins/ByteGame/com.bytedance.starksdk'));
}

test('SDK 目录完整替换、校验、重复执行和回退',async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'gwb-sdk-'));t.after(()=>fs.rm(base,{force:true,recursive:true}));
  const root=path.join(base,'project'),source=path.join(base,'sdk'),target=path.join(root,'Assets/SDK'),jobDir=path.join(base,'job');
  await fs.mkdir(source,{recursive:true});await fs.mkdir(target,{recursive:true});await fs.mkdir(jobDir);
  await core(source,'6.7.4');await fs.writeFile(path.join(source,'plugin.dll'),Buffer.from([0,1,2,255]));
  await writeJson(path.join(target,'package.json'),{name:'com.bytedance.starksdk',version:'6.7.3'});await fs.writeFile(path.join(target,'obsolete.txt'),'old');
  const scan={sdks:[{path:'Assets/SDK'}]},record=await installSdk({root,source,scan,jobDir});
  assert.equal(record.state,'applied');assert.equal(await fs.stat(path.join(target,'obsolete.txt')).catch(()=>null),null);assert.deepEqual(await fs.readFile(path.join(target,'plugin.dll')),Buffer.from([0,1,2,255]));
  assert.equal(await installSdk({root,source,scan,jobDir:path.join(base,'second')}),null);
  await rollbackSdk(root,jobDir);assert.equal(await fs.readFile(path.join(target,'obsolete.txt'),'utf8'),'old');
});

test('工程、Assets、抖音、Src 和核心包目录均可定位同一官方库',async t=>{
  const base=await fixture(t),root=path.join(base,'project');await project(root,{sdk:true});
  const expected=path.join(root,'Assets/Plugins/ByteGame/com.bytedance.starksdk');
  for(const rel of ['','Assets','Assets/抖音','Assets/抖音/Src','Assets/Plugins/ByteGame/com.bytedance.starksdk']){
    const result=await resolveSdk({source:path.join(root,rel),root});assert.equal(result.status,'ready',rel);assert.equal(result.core.path,expected);
  }
});

test('只有接入脚本时明确报缺核心库，不伪造 SDK 完整状态',async t=>{
  const base=await fixture(t),root=path.join(base,'project');await project(root);
  const result=await resolveSdk({source:path.join(root,'Assets/抖音/Src'),root});
  assert.equal(result.status,'missing');assert.match(result.message,/已识别抖音接入脚本/);assert.match(result.message,/缺少官方核心库/);assert.equal(result.core,null);
  const scan=await scanProject(root);assert.equal(scan.sdks.length,0);assert.equal(scan.integrations.length,1);assert.ok(scan.findings.some(f=>f.id==='sdk-missing'));
});

test('从登记工程补齐核心库，记录来源，业务目录不误装进核心库',async t=>{
  const base=await fixture(t),root=path.join(base,'target'),donor=path.join(base,'donor');await project(root);await project(donor,{sdk:true});
  const source=path.join(root,'Assets/抖音/Src'),registeredProjects=[{id:'donor',name:'已登记项目',sourcePath:donor}];
  const result=await resolveSdk({source,root,registeredProjects});assert.equal(result.status,'ready');assert.equal(result.origin,'registered-project');assert.equal(result.core.projectId,'donor');
  const jobDir=path.join(base,'job');await fs.mkdir(jobDir);
  const tx=await installSdk({root,source,scan:await scanProject(root),jobDir,registeredProjects});
  assert.equal(tx.requestedPath,source);assert.equal(tx.version,'6.7.3');assert.equal(tx.source,result.core.path);
  assert.equal((await scanProject(root)).sdks.length,1);assert.equal(await fs.stat(path.join(root,tx.target,'DYADSS.cs')).catch(()=>null),null);
  assert.match(await fs.readFile(path.join(root,'Assets/抖音/Src/DYADSS.cs'),'utf8'),/class DYADSS/);
  await rollbackSdk(root,jobDir);assert.equal((await scanProject(root)).sdks.length,0);
});

test('残缺 package.json 不当作完整核心库，也不静默换用其他版本',async t=>{
  const base=await fixture(t),root=path.join(base,'project');await project(root);
  const broken=path.join(root,'Assets/BrokenSDK');await writeJson(path.join(broken,'package.json'),{name:'com.bytedance.starksdk',version:'bad'});
  const donor=path.join(base,'donor');await project(donor,{sdk:true});
  const result=await resolveSdk({source:broken,root,registeredProjects:[{sourcePath:donor}]});assert.equal(result.status,'missing');assert.match(result.message,/ttsdk.dll/);assert.equal(result.core,null);
  const scan=await scanProject(root);assert.equal(scan.sdks.length,0);assert.ok(scan.findings.some(f=>f.id==='sdk-incomplete'));
});

test('多个可复用核心库提示明确选择，错误路径不会触发替代安装',async t=>{
  const base=await fixture(t),root=path.join(base,'target');await project(root);
  const registeredProjects=[];
  for(const name of ['one','two']){const sourcePath=path.join(base,name);await project(sourcePath,{sdk:true});registeredProjects.push({name,sourcePath});}
  const result=await resolveSdk({source:path.join(root,'Assets/抖音'),root,registeredProjects});assert.equal(result.status,'ambiguous');assert.equal(result.core,null);assert.equal(result.candidates.length,2);
  assert.equal((await resolveSdk({source:path.join(base,'missing'),root,registeredProjects})).status,'invalid');
  await fs.mkdir(path.join(base,'unrelated'));assert.equal((await resolveSdk({source:path.join(base,'unrelated'),root,registeredProjects})).status,'invalid');
});

test('嵌入式 Packages 官方核心包可扫描、替换并回退',async t=>{
  const base=await fixture(t),root=path.join(base,'project');await project(root);
  const target=path.join(root,'Packages/com.bytedance.starksdk'),source=path.join(base,'replacement');await core(target);await core(source,'6.7.4');
  const scan=await scanProject(root);assert.equal(scan.sdks[0].path,'Packages/com.bytedance.starksdk');
  const jobDir=path.join(base,'job');await fs.mkdir(jobDir);
  await installSdk({root,source,scan,jobDir});assert.equal((await scanProject(root)).sdks[0].version,'6.7.4');
  await rollbackSdk(root,jobDir);assert.equal((await scanProject(root)).sdks[0].version,'6.7.3');
});
