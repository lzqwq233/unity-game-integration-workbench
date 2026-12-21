import fs from 'node:fs/promises';
import path from 'node:path';
import {walk,exists,readJson} from './files.mjs';
import {inspectSdk,discoverSdks,isIntegrationScript} from './sdk-discovery.mjs';

export async function scanProject(root) {
  for(const name of ['Assets','Packages','ProjectSettings'])if(!await exists(path.join(root,name)))throw new Error(`不是完整的 Unity 项目：缺少 ${name}`);
  const versionText=await fs.readFile(path.join(root,'ProjectSettings/ProjectVersion.txt'),'utf8').catch(()=>'');
  const version=versionText.match(/m_EditorVersion:\s*(\S+)/)?.[1]||'未知';
  const build=await fs.readFile(path.join(root,'ProjectSettings/EditorBuildSettings.asset'),'utf8').catch(()=>'');
  const scenes=[...build.matchAll(/- enabled: (\d)\r?\n\s+path: (.+)/g)].map(m=>({enabled:m[1]==='1',path:m[2].trim()}));
  const scripts=[],sdks=[],integrations=[],configFiles=[],legacy=[],findings=[],guidMap=new Map();
  let assetCount=0;
  for await(const rel of walk(path.join(root,'Assets'))) {
    assetCount++;
    if(rel.endsWith('.meta')) {const t=await fs.readFile(path.join(root,'Assets',rel),'utf8');const g=t.match(/^guid:\s*(\w+)/m)?.[1];if(g)guidMap.set(g,`Assets/${rel.slice(0,-5)}`);}
    if(rel.endsWith('package.json')) {
      const json=await readJson(path.join(root,'Assets',rel)).catch(()=>null);
      if(json?.name==='com.bytedance.starksdk'){
        const relative=`Assets/${path.posix.dirname(rel)}`,core=await inspectSdk(path.join(root,relative));
        if(core.complete)sdks.push({...core,path:relative});
        else findings.push({id:'sdk-incomplete',severity:'error',file:relative,message:`官方核心库文件不完整，缺少 ${core.missing.join('、')}`});
      }
    }
    if(!rel.endsWith('.cs')||/Plugins\/ByteGame\//i.test(rel))continue;
    const text=await fs.readFile(path.join(root,'Assets',rel),'utf8');
    const file=`Assets/${rel}`;scripts.push({path:file,size:Buffer.byteLength(text),text});
    if(isIntegrationScript(text))integrations.push(file);
    if(/class\s+(DouyinGameConfig|DouyinConfig)\b/.test(text))configFiles.push(file);
    if(/\b(VIVO|OppoADSS|VivoADSS|HonorADSS|QG\.)/.test(text)&&!text.split('\n').every(l=>!l.match(/VIVO|OppoADSS|VivoADSS|HonorADSS|QG\./)||/^\s*\/\//.test(l)))legacy.push(file);
    if(/while\s*\(\s*true\s*\)/.test(text)&&/lastIndex|lastTrack|NewRandomTrack/.test(text))findings.push({id:'music-loop',severity:'warning',file,message:'随机音乐存在无界重试，需检查单曲与广告暂停场景'});
    if(/sideBarBtn\.SetActive\(false\)/.test(text))findings.push({id:'sidebar-hidden',severity:'info',file,message:'侧边栏脚本存在主动隐藏逻辑，可按项目配置处理'});
    if(/https?:\/\//.test(text)&&/GetOpenID|GetOpenId|loginCode/.test(text))findings.push({id:'login-endpoint',severity:'warning',file,message:'登录代码包含服务端地址，接入时核对是否属于当前游戏'});
  }
  const manifest=await readJson(path.join(root,'Packages/manifest.json'),{});
  for(const core of (await discoverSdks(path.join(root,'Packages'))).cores){
    const relative=path.relative(root,core.path).replaceAll('\\','/');
    if(core.complete)sdks.push({...core,path:relative});
    else findings.push({id:'sdk-incomplete',severity:'error',file:relative,message:`官方核心库文件不完整，缺少 ${core.missing.join('、')}`});
  }
  for(const [name,value]of Object.entries(manifest.dependencies||{}))if(String(value).startsWith('file:'))findings.push({id:'local-package',severity:'warning',message:`本地包 ${name}：${value}，副本中需保持可解析`});
  const routing=scripts.filter(s=>/class\s+(ADSS|DYADSS|AdmobHandler|UnityAdsManager)\b/.test(s.text)).map(s=>s.path);
  const adapter=scripts.some(s=>s.path.endsWith('/PowerUpController.cs'))&&scripts.some(s=>/class\s+DouyinIntegrationChecks\b/.test(s.text))?'goclimb-douyin':scripts.some(s=>/class\s+DYADSS\b/.test(s.text))?'legacy-dyadss':'generic-unity';
  if(integrations.length)findings.push({id:'douyin-integration',severity:'info',message:`已识别 ${integrations.length} 个抖音接入脚本；官方核心库单独检测`});
  if(!sdks.length)findings.push({id:'sdk-missing',severity:'error',message:integrations.length?'已识别抖音接入脚本，但尚缺完整官方 TTSDK 核心库；执行时可从已登记项目补齐':'未找到完整官方 TTSDK 包，请选择 SDK 来源目录'});
  if(legacy.length)findings.push({id:'legacy-references',severity:'warning',message:`${legacy.length} 个脚本含旧渠道标识，需区分有效调用与兼容入口`});
  return {root,version,scenes,sdks,integrations,configFiles,routing,adapter,assetCount,scriptCount:scripts.length,findings,scripts:scripts.map(({text,...s})=>s)};
}
