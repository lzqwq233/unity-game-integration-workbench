const {app,BrowserWindow,ipcMain,dialog,shell}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {revealWindow}=require('./window-lifecycle.cjs');
let workbench,window;
app.setName('游戏接入工作台');
const dataDir=path.resolve(process.env.GW_DATA_DIR||(app.isPackaged?path.join(app.getPath('userData'),'workspace'):path.resolve(__dirname,'../.workbench')));
const logFile=path.join(dataDir,'logs','desktop.jsonl');
function log(event,details={}){
  try{fs.mkdirSync(path.dirname(logFile),{recursive:true});fs.appendFileSync(logFile,JSON.stringify({time:new Date().toISOString(),pid:process.pid,event,...details})+'\n');}catch(error){console.error('无法写入启动日志',error.message);}
}
function showWindow(reason){
  if(revealWindow(window))log('window-visible',{reason,visible:window.isVisible(),minimized:window.isMinimized()});
}
if(!app.requestSingleInstanceLock())app.quit();
else{
  log('app-start',{exe:process.execPath,dataDir});
  app.on('second-instance',()=>{log('second-instance');showWindow('second-instance');});
  app.on('activate',()=>showWindow('activate'));
  app.whenReady().then(async()=>{
    const {startServer}=await import('../lib/server.mjs');
    workbench=await startServer({dataDir});
    window=new BrowserWindow({width:1450,height:940,minWidth:1100,minHeight:740,show:false,title:'游戏接入工作台',backgroundColor:'#f4f6f8',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    window.once('ready-to-show',()=>showWindow('ready-to-show'));
    window.on('closed',()=>{window=null;log('window-closed');});
    window.webContents.on('render-process-gone',(_event,details)=>log('renderer-exit',{reason:details.reason,exitCode:details.exitCode}));
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    window.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith(workbench.url+'/'))event.preventDefault();});
    ipcMain.handle('choose-path',async(_event,type)=>{
      const options=type==='directory'?{properties:['openDirectory']}:{properties:['openFile'],filters:type==='parameters'?[{name:'参数文本',extensions:['txt','json']}]:[{name:'可执行程序',extensions:['exe']}]};
      const result=await dialog.showOpenDialog(window,options);return result.canceled?null:result.filePaths[0];
    });
    ipcMain.handle('open-path',async(_event,value)=>{
      const state=workbench.engine.snapshot();
      const roots=[workbench.engine.dataDir,...state.projects.map(p=>p.sourcePath)];
      const resolved=path.resolve(value);
      if(!roots.some(root=>{const rel=path.relative(path.resolve(root),resolved);return rel===''||(!rel.startsWith('..')&&!path.isAbsolute(rel));}))throw new Error('只能打开已登记项目和工作台报告');
      return shell.openPath(resolved);
    });
    await window.loadURL(workbench.url);
    showWindow('page-loaded');
    log('startup-ready',{url:workbench.url});
  }).catch(error=>{log('startup-error',{message:error.stack||error.message});dialog.showErrorBox('工作台启动失败',`${error.stack||error.message}\n\n启动日志：${logFile}`);app.quit();});
  app.on('before-quit',()=>{if(workbench)for(const {controller}of workbench.engine.running.values())controller.abort();});
  app.on('window-all-closed',()=>app.quit());
}
