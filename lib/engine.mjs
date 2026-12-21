import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {exists,readJson,writeJson,copyTree,projectFingerprint,safePath,within} from './files.mjs';
import {scanProject} from './scanner.mjs';
import {validateParameters} from './parameters.mjs';
import {applyPatches,rollback} from './patches.mjs';
import {prepareMigrationPatches,modules} from './modules.mjs';
import {repairWithCodex,writeHandoff,codexStatus} from './codex.mjs';
import {discoverUnity} from './process.mjs';
import {runUnity,auditPackage} from './unity.mjs';
import {installSdk,rollbackSdk} from './sdk.mjs';
import {resolveSdk} from './sdk-discovery.mjs';

export function separateVerificationNotes(job){
  const evidence=job.evidence||{};
  if(!evidence.structure?.passed||!evidence.smoke?.passed||!evidence.build?.passed||!evidence.package?.passed)return false;
  const notes=(job.blockers||[]).filter(value=>/^(按要求|遵照要求)(未构建|未运行|未执行)/.test(value));
  if(!notes.length)return false;
  job.validationNotes=[...new Set([...(job.validationNotes||[]),...notes])];job.blockers=job.blockers.filter(value=>!notes.includes(value));
  if(job.status==='needs_attention'&&!job.blockers.length){job.status='completed';job.message='本地检查和构建通过；真机广告待验收';}
  return true;
}

export class Workbench extends EventEmitter {
  constructor(dataDir){super();this.dataDir=path.resolve(dataDir);this.state={projects:[],jobs:[],settings:{maxRepairRounds:3,smokeSeconds:15,unityTimeoutMinutes:40,codexTimeoutMinutes:12,aiEnabled:true}};this.running=new Map();}
  async init(){
    await fs.mkdir(this.dataDir,{recursive:true});
    const old=await readJson(path.join(this.dataDir,'state.json'));if(old)this.state={...this.state,...old,settings:{...this.state.settings,...old.settings}};
    for(const job of this.state.jobs)if(job.status==='running'||job.status==='queued'){job.status='interrupted';job.message='上次工作台关闭，任务已中断；可重新执行';}
    for(const job of this.state.jobs)if(separateVerificationNotes(job)){
      const p=this.state.projects.find(p=>p.id===job.projectId);if(p&&job.reportDir){await writeJson(path.join(job.reportDir,'report.json'),{...job,logs:undefined});await fs.writeFile(path.join(job.reportDir,'交付报告.md'),this.markdown(p,job));}
    }
    await this.save();return this;
  }
  async save(){this.writeQueue=(this.writeQueue||Promise.resolve()).catch(()=>{}).then(()=>writeJson(path.join(this.dataDir,'state.json'),this.state));await this.writeQueue;this.emit('change');}
  snapshot(){return structuredClone({...this.state,modules});}
  async environment(){return {unity:await discoverUnity(),codex:await codexStatus(this.state.settings.codexPath),dataDir:this.dataDir};}
  project(id){const value=this.state.projects.find(p=>p.id===id);if(!value)throw new Error('项目不存在');return value;}
  async identifySdk(id,source){
    const p=this.project(id);
    return resolveSdk({source:source??p.sdkSource,root:p.managedPath||p.sourcePath,registeredProjects:this.state.projects});
  }
  async addProject(sourcePath){
    sourcePath=path.resolve(sourcePath);
    const existing=this.state.projects.find(p=>p.sourcePath.toLowerCase()===sourcePath.toLowerCase());if(existing)return existing;
    const scan=await scanProject(sourcePath);
    const p={id:crypto.randomUUID(),name:path.basename(sourcePath),sourcePath,managedPath:null,scan,config:{appId:'',rewardedVideoId:'',interstitialId:'',bannerId:'',displayName:'',applyDisplayName:false},evidence:{},createdAt:new Date().toISOString()};
    // Read public game parameters, never auth/config files from Codex.
    for(const rel of scan.configFiles){
      const text=await fs.readFile(path.join(sourcePath,rel),'utf8');
      for(const [field,key]of Object.entries({AppId:'appId',RewardedVideoId:'rewardedVideoId',InterstitialId:'interstitialId',BannerId:'bannerId',DisplayName:'displayName'})){
        const m=text.match(new RegExp(`\\b${field}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")`));if(m)try{p.config[key]=JSON.parse(m[1]);}catch{}
      }
    }
    this.state.projects.push(p);await this.save();return p;
  }
  async updateProject(id,values){
    const p=this.project(id);if(this.running.has(id))throw new Error('项目正在执行，完成或取消后再修改配置');
    const before=JSON.stringify({config:p.config,name:p.name,unityPath:p.unityPath,sdkSource:p.sdkSource,repairGoal:p.repairGoal});
    if(values.resetCopy){p.copyGeneration=(p.copyGeneration||0)+1;p.managedPath=null;p.scan=await scanProject(p.sourcePath);p.evidence={};}
    if(values.config)p.config={...p.config,...values.config};
    for(const key of ['name','unityPath','sdkSource','repairGoal'])if(key in values)p[key]=String(values[key]||'');
    if(before!==JSON.stringify({config:p.config,name:p.name,unityPath:p.unityPath,sdkSource:p.sdkSource,repairGoal:p.repairGoal}))p.evidence={};await this.save();return p;
  }
  async settings(values){
    for(const key of ['codexPath','model','unityTimeoutMinutes','codexTimeoutMinutes','maxRepairRounds','smokeSeconds','aiEnabled'])if(key in values)this.state.settings[key]=values[key];
    this.state.settings.maxRepairRounds=Math.max(0,Math.min(5,Number(this.state.settings.maxRepairRounds)||0));
    this.state.settings.unityTimeoutMinutes=Math.max(2,Math.min(120,Number(this.state.settings.unityTimeoutMinutes)||40));
    this.state.settings.smokeSeconds=Math.max(8,Math.min(120,Number(this.state.settings.smokeSeconds)||15));
    await this.save();return this.state.settings;
  }
  async start(id,mode='full'){
    if(!['prepare','validate','build','full','repair','handoff','rollback'].includes(mode))throw new Error('未知任务类型');
    const p=this.project(id);if(this.running.has(id))throw new Error('该项目已有任务正在执行');
    const job={id:crypto.randomUUID(),projectId:id,mode,status:'queued',stage:'queued',startedAt:new Date().toISOString(),logs:[],steps:[],transactions:[]};
    this.state.jobs.unshift(job);const controller=new AbortController();this.running.set(id,{job,controller});await this.save();
    this.execute(p,job,controller.signal).catch(async error=>{
      job.status=controller.signal.aborted?'cancelled':'failed';job.message=error.message;job.endedAt=new Date().toISOString();job.evidence=structuredClone(p.evidence);
      const reportDir=path.join(this.dataDir,'jobs',job.id);await fs.mkdir(reportDir,{recursive:true});await writeJson(path.join(reportDir,'report.json'),{...job,logs:undefined});await fs.writeFile(path.join(reportDir,'交付报告.md'),this.markdown(p,job));await this.save();
    }).finally(()=>{this.running.delete(id);this.emit('change');});
    return job;
  }
  async cancel(id){const run=this.running.get(id);if(!run)throw new Error('没有运行中的任务');run.controller.abort();return {cancelled:true};}
  async log(job,text){if(!text)return;const entry={time:new Date().toISOString(),text:String(text).slice(0,4000)};job.logs.push(entry);if(job.logs.length>300)job.logs.shift();this.emit('log',{jobId:job.id,...entry});await fs.appendFile(path.join(this.dataDir,'jobs',job.id,'events.jsonl'),JSON.stringify(entry)+'\n');}
  async step(job,name,operation){
    const item={name,status:'running',startedAt:new Date().toISOString()};job.steps.push(item);job.stage=name;await this.save();
    try{const result=await operation();item.status='passed';item.endedAt=new Date().toISOString();await this.save();return result;}
    catch(error){item.status='failed';item.message=error.message;item.endedAt=new Date().toISOString();await this.save();throw error;}
  }
  async execute(p,job,signal){
    job.status='running';const dir=path.join(this.dataDir,'jobs',job.id);await fs.mkdir(dir,{recursive:true});job.reportDir=dir;await this.save();
    const log=text=>{this.log(job,text).catch(()=>{});};
    if(job.mode==='rollback'){
      if(!p.managedPath)throw new Error('没有验证副本');
      const latest=this.state.jobs.filter(j=>j.projectId===p.id&&j.id!==job.id);
      let done=false;for(const oldJob of latest){
        const oldDir=path.join(this.dataDir,'jobs',oldJob.id),history=path.join(oldDir,'history');
        for(const id of [...(oldJob.transactions||[])].reverse()){
          const tx=await readJson(path.join(history,id,'transaction.json'));if(tx?.state==='applied'){await rollback(p.managedPath,history,id);done=true;break;}
        }
        if(!done){const sdk=await readJson(path.join(oldDir,'sdk-transaction.json'));if(sdk?.state==='applied'){await rollbackSdk(p.managedPath,oldDir);done=true;}}
        if(done)break;
      }
      if(!done)throw new Error('没有可回退的修改');p.evidence={};job.status='completed';job.message='最近一次文本修改已回退';await this.save();return;
    }
    if(!p.managedPath){
      await this.step(job,'创建独立验证副本',async()=>{
        const target=path.join(this.dataDir,'projects',p.copyGeneration?`${p.id}-${p.copyGeneration}`:p.id);
        if(await exists(target)){
          const marker=await readJson(path.join(target,'.game-workbench-owned.json'));
          if(marker?.projectId!==p.id||!marker.incomplete)throw new Error('副本目录已存在但没有完成登记，请检查后重新添加项目');
        }
        await fs.mkdir(target,{recursive:true});
        await writeJson(path.join(target,'.game-workbench-owned.json'),{projectId:p.id,sourcePath:p.sourcePath,incomplete:true});
        for(const folder of ['Assets','Packages','ProjectSettings']){
          signal.throwIfAborted();await copyTree(path.join(p.sourcePath,folder),path.join(target,folder),{signal,onProgress:s=>log(`${folder}：已复制 ${s.count} 个文件`)});
        }
        p.managedPath=target;await writeJson(path.join(target,'.game-workbench-owned.json'),{projectId:p.id,sourcePath:p.sourcePath});
        p.sourceFingerprint=await projectFingerprint(p.sourcePath);log('副本完成，原工程未修改');
      });
    }
    const root=p.managedPath;job.managedPath=root;
    const ownership=await readJson(path.join(root,'.game-workbench-owned.json'));if(ownership?.projectId!==p.id)throw new Error('副本所有权标记不匹配');
    if(path.resolve(root)===path.resolve(p.sourcePath))throw new Error('禁止在原工程执行修改');
    let scan=await scanProject(root);p.scan=scan;
    const errors=validateParameters(p.config);if(errors.length)throw new Error(errors.join('；'));
    if(job.mode==='handoff'){
      const handoff=await writeHandoff({root,reportDir:dir,scan,config:p.config,diagnostics:JSON.stringify(scan.findings)});job.handoff=handoff;job.status='completed';job.message='已生成聊天修复交接文件';await this.save();return;
    }
    if(['prepare','full','repair','validate','build'].includes(job.mode)){
      await this.step(job,'安装桥接并同步参数',async()=>{
        job.sdkResolution=await this.identifySdk(p.id,p.sdkSource);
        log(job.sdkResolution.message);
        job.sdkTransaction=await installSdk({root,source:p.sdkSource,scan,jobDir:dir,signal,resolution:job.sdkResolution,onProgress:s=>log(`SDK：已复制 ${s.count} 个文件`)});
        scan=await scanProject(root);
        const patches=await prepareMigrationPatches(root,scan,p.config,p.sdkSource);
        const text=patches;text.push({path:'Assets/GameWorkbench/Runtime/Resources/GameWorkbenchConfig.json',content:JSON.stringify(p.config,null,2),reason:'生成运行参数'});
        const transaction=await applyPatches(root,text,path.join(dir,'history'));if(transaction.files.length)job.transactions.push(transaction.id);
        p.evidence={};scan=await scanProject(root);p.scan=scan;
      });
    }
    const environments=await discoverUnity();const unity=p.unityPath||environments.find(e=>e.version===scan.version)?.path;
    const settings=this.state.settings;
    const invoke=stage=>runUnity({root,unityPath:unity,stage,config:p.config,jobDir:dir,settings,signal,onLine:log,adapter:scan.adapter});
    const validate=async()=>{
      const config=await invoke('configure');const structure=await invoke('validate');const smoke=await invoke('smoke');
      const business=scan.adapter==='goclimb-douyin'?await invoke('business'):{passed:false,message:'当前项目尚未配置业务回归适配器'};
      p.evidence={configured:config,structure,smoke,business,device:{passed:false,message:'尚未真机验收'}};
      if(['build','full'].includes(job.mode)){
        await this.step(job,'官方 SDK 构建与产物核对',async()=>{
          p.evidence.build=await invoke('build');p.evidence.package=await auditPackage(root,p.config,job.id);job.outputPath=p.evidence.package.output;
        });
      }
      return p.evidence;
    };
    let attempts=0,lastError;
    if(job.mode==='repair'||job.mode==='full'&&p.repairGoal)lastError=new Error(p.repairGoal||'用户要求分析 SDK 引用、奖励业务和当前游戏问题，修复必要问题；无问题可返回空补丁。');
    else if(job.mode==='full'&&scan.adapter==='generic-unity')lastError=new Error('新项目尚无业务适配器。请将旧广告业务入口转接到 GameWorkbench.Ads.ShowReward(onReward,onFailure)，插屏转接 ShowInterstitial；保留 UI 和奖励业务。');
    else if(job.mode!=='prepare'){
      try{await this.step(job,'Unity 编译、场景与跨帧运行',validate);}catch(error){lastError=error;}
    }
    while(lastError&&settings.aiEnabled&&attempts<settings.maxRepairRounds){
      signal.throwIfAborted();const roundDir=path.join(dir,`repair-${++attempts}`);await fs.mkdir(roundDir,{recursive:true});
      const diagnosis=lastError.diagnostics||lastError.stack||lastError.message;
      await writeHandoff({root,reportDir:dir,scan,config:p.config,diagnostics:diagnosis});
      const result=await this.step(job,`Codex 分析与修复 · 第 ${attempts} 轮`,()=>repairWithCodex({root,reportDir:roundDir,scan,diagnostics:diagnosis,config:p.config,settings,signal,onLine:log}));
      log(result.summary);job.aiSummary=result.summary;job.blockers=result.blockers;
      if(!result.patches.length){if(!result.blockers.length){lastError=null;await this.step(job,'Codex 分析后 Unity 验证',validate);}break;}
      const tx=await applyPatches(root,result.patches,path.join(dir,'history'),{ai:true});job.transactions.push(tx.id);
      p.evidence={};
      try{await this.step(job,`修复后 Unity 验证 · 第 ${attempts} 轮`,validate);lastError=null;}
      catch(error){await rollback(root,path.join(dir,'history'),tx.id);log('本轮验证失败，已回退本轮补丁');lastError=error;}
    }
    if(lastError){const handoff=await writeHandoff({root,reportDir:dir,scan,config:p.config,diagnostics:lastError.diagnostics||lastError.message});job.handoff={path:handoff.path};throw new Error(`${lastError.message}；已生成聊天修复交接文件`);}
    job.fingerprint=await projectFingerprint(root);p.evidence.fingerprint=job.fingerprint;job.evidence=structuredClone(p.evidence);
    job.status=job.blockers?.length?'needs_attention':'completed';job.endedAt=new Date().toISOString();job.message=job.mode==='prepare'?'参数和接入桥接已准备；尚未进行 Unity 运行及打包':job.outputPath?'本地检查和构建通过；真机广告待验收':'本地检查完成；尚未进行真机验收';
    if(job.blockers?.length)job.message+='；仍有待处理项：'+job.blockers.join('；');
    separateVerificationNotes(job);
    await writeJson(path.join(dir,'report.json'),{...job,logs:undefined});await fs.writeFile(path.join(dir,'交付报告.md'),this.markdown(p,job));await this.save();
  }
  markdown(p,job){return `# ${p.name} · 接入与修复报告\n\n${job.message}\n\n- 原工程：${p.sourcePath}\n- 验证副本：${p.managedPath}\n- 完成时间：${job.endedAt}\n- 项目内容 SHA-256：${job.fingerprint}\n- SDK 识别：${job.sdkResolution?.message||'未执行'}\n- SDK 实际来源：${job.sdkResolution?.core?.path||'未执行'}\n- SDK 版本：${job.sdkResolution?.core?.version||'未执行'}\n- 导出包：${job.outputPath||'未构建'}\n- 真机广告：未验收\n\n${job.steps.map(s=>`- ${s.status==='passed'?'通过':'未通过'}：${s.name}`).join('\n')}\n\n本地启动运行不代表所有关卡已游玩。广告模拟不代表真机广告下发成功。修改源码或参数后需重新验证与构建。\n`;}
}
