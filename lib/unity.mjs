import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import {runProcess} from './process.mjs';
import {readJson,writeJson,exists,hash,walk} from './files.mjs';

export async function runUnity({root,unityPath,stage,config,jobDir,settings,signal,onLine,adapter}) {
  if(!unityPath||!await exists(unityPath))throw new Error('未找到对应 Unity 编辑器，请在设置中配置');
  const dir=path.join(root,'GameWorkbenchReports');await fs.mkdir(dir,{recursive:true});
  await writeJson(path.join(dir,'request.json'),{...config,stage,runId:path.basename(jobDir),outputDirectory:path.join(root,'Builds/GameWorkbench',path.basename(jobDir)),smokeSeconds:settings.smokeSeconds||12});
  const business=stage==='business'&&adapter==='goclimb-douyin';
  const businessFile=path.join(root,'Builds/DouyinValidation/unity-validation.txt');
  const reportFile=path.join(dir,`${stage}.json`);await fs.rm(reportFile,{force:true});
  if(business)await fs.rm(businessFile,{force:true});
  const logFile=path.join(jobDir,`unity-${stage}-${Date.now()}.log`);
  const method=business?'DouyinIntegrationChecks.RunBatch':`GameWorkbench.EditorBridge.${stage==='smoke'?'Smoke':'Execute'}`;
  const args=['-batchmode','-projectPath',root,'-buildTarget','WebGL','-logFile',logFile,'-executeMethod',method];
  // Smoke exits asynchronously after multiple real Update frames; do not pass -quit.
  if(stage!=='smoke'&&!business)args.push('-quit');
  let position=0,polling=false;
  const monitor=setInterval(async()=>{
    if(polling)return;polling=true;
    try{
      const stat=await fs.stat(logFile);if(stat.size<=position)return;
      const handle=await fs.open(logFile,'r');const size=Math.min(stat.size-position,64000),buffer=Buffer.alloc(size);
      try{await handle.read(buffer,0,size,stat.size-size);}finally{await handle.close();}
      position=stat.size;
      const lines=buffer.toString('utf8').split('\n').filter(l=>/\[\d+\/\d+|Start importing|GameWorkbench|error CS|Build completed|Wasm|Succeeded|Exception:/.test(l)).slice(-2);
      if(lines.length)onLine?.(lines.join('\n').slice(0,1200));
    }catch{}finally{polling=false;}
  },8000);
  let result;
  try{result=await runProcess(unityPath,args,{cwd:root,signal,timeoutMs:(settings.unityTimeoutMinutes||40)*60000,onLine:line=>onLine?.(line.slice(0,1200))});}
  finally{clearInterval(monitor);}
  let logText=await fs.readFile(logFile,'utf8').catch(()=>'');
  onLine?.(logText.split('\n').filter(l=>/error|exception|Workbench|Succeeded|Failed/i.test(l)).slice(-20).join('\n'));
  let report=await readJson(reportFile);
  if(business){
    const text=await fs.readFile(businessFile,'utf8').catch(()=>'');
    const passed=result.code===0&&/PLAY_SMOKE_PASS/.test(text)&&/VALIDATION_PASS/.test(text)&&!/PLAY_SMOKE_FAIL|VALIDATION_FAIL/.test(text);
    report={passed,runId:path.basename(jobDir),message:passed?'GoClimb 菜单、首关及激励道具业务回归通过':'GoClimb 业务回归未通过',details:text};
    await writeJson(reportFile,report);
  }
  if(result.code!==0||!report?.passed||report.runId!==path.basename(jobDir)){
    const error=new Error(`Unity ${stage} 未通过：${report?.message||`退出码 ${result.code}，请查看日志`}`);
    const relevant=[...new Set(logText.split('\n').filter(line=>/error CS\d+|error:|Exception:|Error:|Scripts have compiler errors|Build completed with a result/.test(line)))].slice(-80);
    error.diagnostics=`Unity 阶段：${stage}\n${relevant.length?relevant.join('\n'):logText.slice(-20000)}\n阶段报告：${JSON.stringify(report)}`;throw error;
  }
  return {...report,logFile,reportFile};
}
export async function auditPackage(root,config,jobId){
  const output=path.join(root,'Builds/GameWorkbench',jobId,'tt-minigame');
  for(const name of ['game.js','game.json','project.config.json'])if(!await exists(path.join(output,name)))throw new Error(`构建产物缺少 ${name}`);
  const cfg=await readJson(path.join(output,'project.config.json'));
  if(cfg.appid!==config.appId)throw new Error('导出包 AppID 与目标配置不一致');
  if(await exists(path.join(output,'webgl.symbols.json'))){
    cfg.packOptions=cfg.packOptions||{};cfg.packOptions.ignore=cfg.packOptions.ignore||[];
    if(!cfg.packOptions.ignore.some(rule=>rule.value==='webgl.symbols.json'))cfg.packOptions.ignore.push({type:'file',value:'webgl.symbols.json'});
    await writeJson(path.join(output,'project.config.json'),cfg);
  }
  const files=[];let bytes=0,javaScriptChecked=0,wasmChecked=0;
  for await(const rel of walk(output)){
    const file=path.join(output,rel),data=await fs.readFile(file);bytes+=data.length;files.push({path:rel,size:data.length,sha256:hash(data)});
    if(rel.endsWith('.js')){new vm.Script(data.toString('utf8'),{filename:rel});javaScriptChecked++;}
    if(/\.wasm(?:\.br|\.gz)?$/.test(rel)){
      const binary=rel.endsWith('.br')?zlib.brotliDecompressSync(data):rel.endsWith('.gz')?zlib.gunzipSync(data):data;
      if(!WebAssembly.validate(binary))throw new Error(`WASM 文件校验失败：${rel}`);wasmChecked++;
    }
  }
  if(!files.some(f=>/wasm|unityweb|\.br$|\.data$|\.gz$/.test(f.path)))throw new Error('未找到 Unity 代码或资源分包');
  return {passed:true,output,appId:cfg.appid,bytes,files,javaScriptChecked,wasmChecked,deviceVerified:false};
}
