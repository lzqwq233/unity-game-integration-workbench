import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {parseParameters,validateParameters} from '../lib/parameters.mjs';
import {applyPatches,rollback,allowedPatch} from '../lib/patches.mjs';
import {safePath,within,writeJson,hash} from '../lib/files.mjs';
import {configurationPatches} from '../lib/modules.mjs';
import {startServer} from '../lib/server.mjs';

test('中文参数、JSON 参数及冲突提示',()=>{
  const p=parseParameters('游戏名称：示例\nAppID=tt1234567890abcdef\n激励视频广告位：abc123456\n插屏广告：def123456\nAppID:tt9999999999abcdef');
  assert.equal(p.values.displayName,'示例');assert.equal(p.values.rewardedVideoId,'abc123456');assert.equal(p.warnings.length,1);
  assert.deepEqual(validateParameters(p.values),[]);
  assert.equal(parseParameters('{"appId":"tt1234567890","rewardedVideoId":"abc123"}').values.rewardedVideoId,'abc123');
  assert.ok(validateParameters({}).length>0);
});
test('补丁原子校验、回退以及并发修改保护',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'gwb-patch-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'Assets'));await fs.writeFile(path.join(root,'Assets/A.cs'),'public const string Id = "old";');
  const history=path.join(root,'history');
  const tx=await applyPatches(root,[{path:'Assets/A.cs',before:'"old"',after:'"new"'}],history,{ai:true});
  assert.match(await fs.readFile(path.join(root,'Assets/A.cs'),'utf8'),/new/);
  await fs.appendFile(path.join(root,'Assets/A.cs'),'// user edit');
  await assert.rejects(()=>rollback(root,history,tx.id),/又有变化/);
  await fs.writeFile(path.join(root,'Assets/A.cs'),'public const string Id = "new";');await rollback(root,history,tx.id);
  assert.match(await fs.readFile(path.join(root,'Assets/A.cs'),'utf8'),/old/);
  await assert.rejects(()=>applyPatches(root,[{path:'Assets/A.cs',before:'old',after:'changed'},{path:'Assets/A.cs',before:'old',after:'again'}],history,{ai:true}),/重复/);
  assert.match(await fs.readFile(path.join(root,'Assets/A.cs'),'utf8'),/old/);
});
test('路径限制和官方 SDK、验证器保护',()=>{
  assert.throws(()=>within('C:/project','../outside.cs'));
  assert.throws(()=>within('C:/project','C:/outside.cs'));
  assert.equal(allowedPatch('Assets/Plugins/ByteGame/SDK.cs'),false);
  assert.equal(allowedPatch('Assets/GameWorkbench/Editor/EditorBridge.cs'),false);
  assert.equal(allowedPatch('Assets/Editor/DouyinIntegrationChecks.cs'),false);
  assert.equal(allowedPatch('Assets/Scripts/Player.cs'),true);
  assert.equal(allowedPatch('Assets/../auth.json'),false);
});
test('配置迁移保留类与其他字段，重复执行不产生变化',()=>{
  const scan={configFiles:['Assets/DouyinGameConfig.cs']},config={appId:'tt1234567890',rewardedVideoId:'abc123',interstitialId:'',bannerId:''};
  const transform=configurationPatches(scan,config)[0].transform;
  const input='public static class DouyinGameConfig { public const string AppId="ttold"; public const string RewardedVideoId="old"; public const string DisplayName="保持标题"; }';
  const output=transform(input);assert.match(output,/tt1234567890/);assert.match(output,/保持标题/);assert.equal(transform(output),output);
});
test('HTTP 接口要求会话 token 并拒绝跨站访问',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'gwb-server-'));const app=await startServer({dataDir:root});
  t.after(async()=>{await app.close();await fs.rm(root,{recursive:true,force:true});});
  const denied=await fetch(app.url+'/api/state');assert.equal(denied.status,403);
  const html=await(await fetch(app.url)).text();const token=html.match(/name="workbench-token" content="([a-f0-9]+)"/)[1];
  assert.equal((await fetch(app.url+'/api/state',{headers:{'X-Workbench-Token':token}})).status,200);
  assert.equal((await fetch(app.url+'/api/state',{headers:{'X-Workbench-Token':token,Origin:'https://evil.test'}})).status,403);
});

async function bridgeHarness(){
  const code=await fs.readFile(fileURLToPath(new URL('../unity/Plugins/WorkbenchAds.jslib',import.meta.url)),'utf8');
  const queue=[],events=[],ids=[];let memory='correct-id',handlers;
  const ad={onLoad:f=>handlers.load=f,onError:f=>handlers.error=f,onClose:f=>handlers.close=f,load:()=>({then:f=>({catch:()=>{handlers.promiseLoad=f;}})}),show:()=>({then:f=>{handlers.show=f;return{catch:()=>{}};}}),destroy:()=>{},offLoad:()=>{},offError:()=>{},offClose:()=>{}};
  const context={LibraryManager:{library:{}},mergeInto:(lib,obj)=>Object.assign(lib,obj),UTF8ToString:()=>memory,setTimeout:f=>queue.push(f),tt:{createRewardedVideoAd:({adUnitId})=>{ids.push(adUnitId);handlers={};return ad;},createInterstitialAd:()=>ad},JSON,Error,String};
  vm.createContext(context);vm.runInContext(code,context);context.GWBAdState=context.LibraryManager.library.$GWBAdState;
  return {context,lib:context.LibraryManager.library,queue,ids,handlers:()=>handlers,memory:value=>memory=value,flush:()=>{while(queue.length)queue.shift()();}};
}
test('真实桥接代码：复制临时字符串、去重展示、完播和提前关闭',async()=>{
  const h=await bridgeHarness();h.lib.GWBAdBegin(1,1,0);h.memory('reused-memory');h.flush();assert.deepEqual(h.ids,['correct-id']);
  h.handlers().load();h.handlers().promiseLoad();h.handlers().show();
  h.handlers().close({isEnded:true});h.handlers().close({isEnded:true});
  const events=h.context.GWBAdState.events.map(JSON.parse);assert.equal(events.filter(e=>e.kind==='shown').length,1);assert.equal(events.filter(e=>e.kind==='closed').length,1);assert.equal(events.at(-1).ended,true);
  h.lib.GWBAdEnd(1);h.flush();h.lib.GWBAdBegin(1,2,0);h.flush();h.handlers().load();h.handlers().close({isEnded:false});assert.equal(JSON.parse(h.context.GWBAdState.events.at(-1)).ended,false);
});
test('真实桥接代码：旧请求和异步错误不污染新请求',async()=>{
  const h=await bridgeHarness();h.lib.GWBAdBegin(1,1,0);h.flush();const old=h.handlers();h.lib.GWBAdBegin(1,2,0);h.flush();old.error(new Error('late'));assert.equal(h.context.GWBAdState.events.length,0);
  h.handlers().error({errMsg:'no fill'});assert.equal(JSON.parse(h.context.GWBAdState.events[0]).message,'no fill');assert.equal(JSON.parse(h.context.GWBAdState.events[0]).ended,false);
});
