import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function runProcess(executable,args,{cwd,signal,timeoutMs=120000,onLine,logFile,stdin,env}={}) {
  if(signal?.aborted) throw signal.reason||new Error('已取消');
  await fs.mkdir(path.dirname(logFile||path.join(cwd||process.cwd(),'unused')),{recursive:true});
  let log=logFile?await fs.open(logFile,'a'):null;
  return new Promise((resolve,reject)=>{
    let output='',pending='',finished=false,reason=null;
    const child=spawn(executable,args,{cwd,env:env||process.env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    const stop=()=>{
      if(!child.pid) return;
      if(process.platform==='win32') spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',shell:false});
      else child.kill('SIGTERM');
    };
    const abort=()=>{reason=new Error('任务已取消');stop();};
    const timer=setTimeout(()=>{reason=new Error(`执行超时（${Math.round(timeoutMs/1000)} 秒）`);stop();},timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    const consume=data=>{
      const text=data.toString('utf8');output=(output+text).slice(-1500000);log?.write(text).catch(()=>{});
      pending+=text;
      let end;while((end=pending.indexOf('\n'))>=0){onLine?.(pending.slice(0,end).replace(/\r$/,''));pending=pending.slice(end+1);}
      if(pending.length>100000) {onLine?.(pending);pending='';}
    };
    child.stdout.on('data',consume);child.stderr.on('data',consume);
    const finish=async(error,code)=>{
      if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(pending)onLine?.(pending);await log?.close().catch(()=>{});
      if(error||reason)reject(error||reason);else resolve({code,output});
    };
    child.on('error',error=>finish(error));child.on('close',code=>finish(null,code));
    child.stdin.on('error',()=>{});child.stdin.end(stdin||'');
  });
}
export async function findExecutable(name) {
  const dirs=(process.env.PATH||'').split(path.delimiter);
  for(const dir of dirs)for(const suffix of process.platform==='win32'?['.exe','.cmd','']:['']){
    const file=path.join(dir,`${name}${suffix}`);if(await fs.stat(file).catch(()=>null)) return file;
  }
  if(name==='codex'&&process.platform==='win32'&&process.env.LOCALAPPDATA){
    const root=path.join(process.env.LOCALAPPDATA,'OpenAI/Codex/bin');
    const versions=await fs.readdir(root,{withFileTypes:true}).catch(()=>[]);
    const candidates=[];
    for(const version of versions){const file=path.join(root,version.name,'codex.exe');const stat=await fs.stat(file).catch(()=>null);if(stat)candidates.push({file,time:stat.mtimeMs});}
    candidates.sort((a,b)=>b.time-a.time);if(candidates.length)return candidates[0].file;
  }
  return null;
}
export async function discoverUnity() {
  const roots=process.platform==='win32'?['C:/Program Files/Unity/Hub/Editor','D:/Unity/Hub/Editor']:['/Applications/Unity/Hub/Editor'];
  const result=[];
  for(const root of roots)for(const entry of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])) {
    const executable=path.join(root,entry.name,process.platform==='win32'?'Editor/Unity.exe':'Unity.app/Contents/MacOS/Unity');
    if(await fs.stat(executable).catch(()=>null))result.push({version:entry.name,path:executable});
  }
  return result;
}
