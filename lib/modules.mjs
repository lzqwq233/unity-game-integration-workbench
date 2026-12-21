import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {exists,walk,readJson,safePath} from './files.mjs';

export const resourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../unity');
export const modules=[
  {id:'douyin',name:'抖音 SDK 接入',version:'0.1.0',state:'available',description:'参数同步、兼容入口识别、官方导出'},
  {id:'codex',name:'Codex 智能修复',version:'0.1.0',state:'available',description:'本机登录配置、精确补丁、有限轮数修复'},
  {id:'validation',name:'运行与包体验证',version:'0.1.0',state:'available',description:'场景、跨帧运行、构建证据与文件哈希'},
  {id:'branding',name:'标题与侧边栏',version:'0.1.0',state:'optional',description:'首版支持参数中的游戏名称，图标与布局可手动调整'},
  {id:'acquisition',name:'获客与归因',version:'—',state:'planned',description:'预留扩展事件；尚未实现业务接入'}
];
export function configurationPatches(scan,config){
  const result=[];
  // Existing config classes retain their GUIDs and class names.
  for(const file of scan.configFiles){
    result.push({path:file,transform: text=>{
      const fields={AppId:config.appId,RewardedVideoId:config.rewardedVideoId,RewardVideoId:config.rewardedVideoId,InterstitialId:config.interstitialId||'',BannerId:config.bannerId||''};
      if(config.applyDisplayName&&config.displayName)fields.DisplayName=config.displayName;
      for(const [field,value]of Object.entries(fields)){
        const re=new RegExp(`(\\b(?:const|static\\s+readonly)\\s+string\\s+${field}\\s*=\\s*)"(?:[^"\\\\]|\\\\.)*"`,'g');
        text=text.replace(re,(_,prefix)=>prefix+JSON.stringify(value));
      }
      return text;
    },reason:'统一游戏配置参数'});
  }
  return result;
}
export async function prepareMigrationPatches(root,scan,config,sdkSource) {
  const patches=[];
  for(const entry of configurationPatches(scan,config)){
    const file=await safePath(root,entry.path),text=await fs.readFile(file,'utf8');const after=entry.transform(text);
    if(after!==text)patches.push({path:entry.path,before:text,after,reason:entry.reason});
  }
  for await(const rel of walk(resourceRoot))patches.push({path:`Assets/GameWorkbench/${rel}`,content:await fs.readFile(path.join(resourceRoot,rel),'utf8'),reason:'安装工作台 Unity 桥接'});
  return patches;
}
