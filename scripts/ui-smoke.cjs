const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
app.whenReady().then(async()=>{
  const {startServer}=await import('../lib/server.mjs');
  const dataDir=path.resolve('.workbench/ui-test'),reportDir=path.join(dataDir,'screenshots');await fs.mkdir(reportDir,{recursive:true});
  const source=JSON.parse(await fs.readFile(path.resolve('.workbench/state.json'),'utf8'));
  source.jobs=source.jobs.filter(j=>j.status!=='running'&&j.status!=='queued');await fs.writeFile(path.join(dataDir,'state.json'),JSON.stringify(source));
  const server=await startServer({dataDir});
  const win=new BrowserWindow({width:1450,height:1000,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const errors=[];win.webContents.on('console-message',(_event,...args)=>{if(String(args).includes('Error'))errors.push(String(args));});
  await win.loadURL(server.url);
  const execute=code=>win.webContents.executeJavaScript(code);
  const wait=async predicate=>{for(let i=0;i<100;i++){if(await execute(predicate))return;await new Promise(r=>setTimeout(r,100));}throw new Error('等待界面状态超时：'+predicate);};
  await wait("document.querySelector('#project-title').textContent.includes('最强大脑比拼')");
  const capture=async name=>{await new Promise(r=>setTimeout(r,350));await fs.writeFile(path.join(reportDir,name+'.png'),(await win.webContents.capturePage()).toPNG());};
  assert.equal(await execute("document.querySelector('[name=appId]').value"),'tt307d46c0ae04d17a07');
  await capture('01-project');
  await execute("document.querySelector('[data-tab=diagnostics]').click()");assert.equal(await execute("document.querySelector('#tab-diagnostics').hidden"),false);await capture('02-diagnostics');
  await execute("document.querySelector('[data-view=modules]').click()");assert.equal(await execute("document.querySelectorAll('.module-card').length"),5);await capture('03-modules');
  await execute("document.querySelector('[data-view=settings]').click()");await wait("document.querySelector('#environment').textContent.includes('codex-cli')");await capture('04-settings');
  await execute("document.querySelector('[data-view=projects]').click(); document.querySelector('#add-project').click()");assert.equal(await execute("document.querySelector('#add-dialog').open"),true);await capture('05-add-dialog');
  await execute("document.querySelector('#close-dialog').click()");assert.equal(await execute("document.querySelector('#add-dialog').open"),false);
  const mob=source.projects.find(p=>p.name.includes('mobcontrol'));
  if(mob){
    await execute(`document.querySelector('[data-select="${mob.id}"]').click(); document.querySelector('[data-tab=config]').click()`);
    await wait("document.querySelector('#sdk-result').dataset.status==='ready'");
    assert.match(await execute("document.querySelector('#sdk-path').value"),/抖音\\Src$/);
    assert.match(await execute("document.querySelector('#sdk-result').textContent"),/官方核心库 6.7.3/);
    await execute("document.querySelector('#sdk-result').scrollIntoView({block:'center'})");await capture('06-sdk-detection');
    await execute("document.querySelector('#sdk-path').value='C:/missing-sdk-test-folder'; document.querySelector('#sdk-path').dispatchEvent(new Event('change'))");
    await wait("document.querySelector('#sdk-result').dataset.status==='invalid'");
    assert.match(await execute("document.querySelector('#sdk-result').textContent"),/不存在/);
    await execute(`document.querySelector('#sdk-path').value=${JSON.stringify(mob.sdkSource)}; document.querySelector('#identify-sdk').click()`);
    await wait("document.querySelector('#sdk-result').dataset.status==='ready'");
  }
  await fs.writeFile(path.join(dataDir,'ui-test-result.json'),JSON.stringify({passed:true,checks:['真实桌面渲染','试点参数显示','扫描页切换','模块列表','Codex 环境检测','项目弹窗打开关闭',...(mob?['真实抖音 Src 路径识别与版本展示','无效目录提示与重新识别']:[])],errors},null,2));
  console.log('桌面界面检查通过：'+reportDir);win.destroy();await server.close();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
