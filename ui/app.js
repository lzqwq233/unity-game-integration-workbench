const $=selector=>document.querySelector(selector),$$=selector=>[...document.querySelectorAll(selector)];
const token=$('meta[name=workbench-token]').content;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state={projects:[],jobs:[],settings:{},modules:[]},selected=localStorage.getItem('selectedProject'),rendered=null,environment=null,polling=false,toastTimer;
const labels={queued:'等待执行',running:'执行中',completed:'已完成',failed:'未通过',cancelled:'已取消',interrupted:'已中断',needs_attention:'仍需处理'};
async function api(url,body){const res=await fetch(`/api/${url}`,{method:body?'POST':'GET',headers:{'X-Workbench-Token':token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});const data=await res.json();if(!res.ok)throw new Error(data.error||'操作失败');return data;}
function toast(text,error=false){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').classList.toggle('error',error);$('#toast').hidden=false;toastTimer=setTimeout(()=>$('#toast').hidden=true,error?9000:4000);}
function action(fn){return async event=>{try{await fn(event);}catch(error){toast(error.message,true);}};}
function project(){return state.projects.find(p=>p.id===selected);}
function latest(){return state.jobs.find(j=>j.projectId===selected);}
function busy(){return state.jobs.some(j=>j.projectId===selected&&['running','queued'].includes(j.status));}
function setView(view){$$('.view').forEach(el=>el.hidden=el.id!==`view-${view}`);$$('.nav').forEach(el=>el.classList.toggle('active',el.dataset.view===view));$('#page-name').textContent={projects:'项目工作台',history:'执行记录',modules:'功能模块',settings:'环境与 Codex'}[view];if(view==='settings')loadEnvironment();}
function select(id){selected=id;localStorage.setItem('selectedProject',id);rendered=null;render();}
function fillConfig(p){for(const [key,value]of Object.entries(p.config)){const input=$(`#config-form [name="${key}"]`);if(input){if(input.type==='checkbox')input.checked=!!value;else input.value=value||'';}}$('#config-form [name=repairGoal]').value=p.repairGoal||'';$('#sdk-path').value=p.sdkSource||'';$('#unity-path').value=p.unityPath||environment?.unity.find(u=>u.version===p.scan.version)?.path||'';}
function render(){
  if(!project()&&state.projects.length)selected=state.projects[0].id;
  $('#project-count').textContent=state.projects.length;
  $('#project-list').innerHTML=state.projects.length?state.projects.map(p=>`<button class="project-item ${p.id===selected?'active':''}" data-select="${escape(p.id)}"><span class="project-avatar">${escape((p.config.displayName||p.name)[0])}</span><span><strong>${escape(p.config.displayName||p.name)}</strong><small>Unity ${escape(p.scan.version)}</small></span></button>`).join(''):'<p class="muted">暂无项目<br>点击右上角添加</p>';
  $$('[data-select]').forEach(el=>el.onclick=()=>select(el.dataset.select));
  const p=project();$('#empty-project').hidden=!!p;$('#project-detail').hidden=!p;
  if(p){
    const j=latest(),running=busy();$('#project-title').textContent=p.config.displayName||p.name;$('#project-path').textContent=p.sourcePath;
    $('#project-status').textContent=j?labels[j.status]:'待接入';$('#project-status').className=`badge ${j?.status==='completed'?'success':j?.status==='failed'?'error':running?'running':''}`;
    $('#project-stats').innerHTML=[['Unity 版本',p.scan.version],['官方 SDK',p.scan.sdks.map(s=>s.version).join(' / ')||'待补齐'],['启用场景',p.scan.scenes.filter(s=>s.enabled).length],['业务适配',p.scan.adapter==='goclimb-douyin'?'GoClimb':p.scan.adapter==='legacy-dyadss'?'DYADSS 兼容':'通用项目']].map(([label,value])=>`<div class="stat"><small>${escape(label)}</small><strong>${escape(value)}</strong></div>`).join('');
    if(rendered!==p.id){fillConfig(p);rendered=p.id;identifySdk();}
    $('#finding-count').textContent=p.scan.findings.length;
    $('#findings').innerHTML=p.scan.findings.map(f=>`<div class="finding"><strong><span class="severity">${{error:'待处理',warning:'需检查',info:'提示'}[f.severity]}</span>${escape(f.message)}</strong>${f.file?`<small>${escape(f.file)}</small>`:''}</div>`).join('')||'<p>扫描未发现预设规则中的问题，仍需实际运行验证。</p>';
    const e=p.evidence||{};$('#evidence').innerHTML=[['场景引用检查',e.structure?.passed,e.structure?`${e.structure.scenes} 个场景`:'尚未验证'],['启动与跨帧运行',e.smoke?.passed,e.smoke?`${e.smoke.frames} 帧；运行错误 ${e.smoke.runtimeErrors}`:'尚未验证'],['游戏业务回归',e.business?.passed,e.business?.message||'尚未验证'],['官方 SDK 构建',e.build?.passed,e.build?`错误 ${e.build.errors}，警告 ${e.build.warnings}`:'尚未构建'],['导出包核对',e.package?.passed,e.package?`${e.package.files.length} 个文件；${(e.package.bytes/1048576).toFixed(1)} MB`:'尚未检查'],['抖音真机广告',false,'待真机验收']].map(([label,ok,detail])=>`<div class="evidence-row"><strong>${escape(label)}</strong><span class="${ok?'ok':''}">${ok?'✓ ':''}${escape(detail)}</span></div>`).join('');
    $('#job-steps').innerHTML=j?j.steps.map(s=>`<span class="step ${s.status}">${s.status==='passed'?'✓':s.status==='failed'?'×':'◌'} ${escape(s.name)}</span>`).join('')+(j.message?`<span class="step">${escape(j.message)}</span>`:''):'<span class="muted">尚未开始执行</span>';
    const log=$('#job-log'),atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<35;
    log.textContent=j?j.logs.map(l=>`[${new Date(l.time).toLocaleTimeString('zh-CN')}] ${l.text}`).join('\n')||'任务准备中…':'等待任务开始…';if(atBottom)log.scrollTop=log.scrollHeight;
    $('#cancel-job').hidden=!running;$$('[data-run]').forEach(el=>el.disabled=running);$$('#config-form input,#config-form textarea,#config-form button,#import-params').forEach(el=>el.disabled=running||el.getAttribute('value')==='抖音小游戏 · TTSDK');
    $('#open-copy').disabled=!p.managedPath;$('#open-report').disabled=!j?.reportDir;$('#open-output').disabled=!e.package?.output;
    $('#reset-copy').disabled=running;
  }
  $('#history-list').innerHTML=state.jobs.map(j=>{const p=state.projects.find(p=>p.id===j.projectId);return `<div class="panel history-item"><span class="badge ${j.status==='completed'?'success':j.status==='failed'?'error':''}">${labels[j.status]||escape(j.status)}</span><div class="history-body"><strong>${escape(p?.config.displayName||p?.name||'项目')} · ${escape(j.mode)}</strong><p>${escape(j.message||j.stage)}</p></div><small>${new Date(j.startedAt).toLocaleString('zh-CN')}</small><button class="text-button" data-job-project="${escape(j.projectId)}">查看 →</button></div>`;}).join('')||'<div class="panel empty"><p>还没有执行记录</p></div>';
  $$('[data-job-project]').forEach(el=>el.onclick=()=>{select(el.dataset.jobProject);setView('projects');});
  $('#module-list').innerHTML=state.modules.map(m=>`<section class="panel module-card"><span class="badge ${m.state==='available'?'success':''}">${{available:'已实现',optional:'可选能力',planned:'预留扩展'}[m.state]}</span><h2>${escape(m.name)}</h2><p>${escape(m.description)}</p><small>VERSION ${escape(m.version)}</small></section>`).join('');
}
async function refresh(){if(polling)return;polling=true;try{state=await api('state');render();}catch(e){toast(e.message,true);}finally{polling=false;}}
async function loadEnvironment(){try{environment=await api('environment');$('#environment').innerHTML=`<div class="env-block"><strong>Codex CLI ${environment.codex.available?'✓':'待配置'}</strong>${escape(environment.codex.version||'')}<br>${escape(environment.codex.path||'')}<br>${escape(environment.codex.message||'')}</div><div class="env-block"><strong>Unity 编辑器</strong>${environment.unity.map(u=>`${escape(u.version)}<br><small>${escape(u.path)}</small>`).join('<br><br>')||'未在默认位置检测到，可为项目手动选择'}</div><div><strong>本地数据目录</strong>${escape(environment.dataDir)}</div>`;}catch(e){$('#environment').textContent=e.message;}}
async function choose(type,input){if(!window.desktop){toast('浏览器模式请直接填写完整路径');return;}const value=await window.desktop.choosePath(type);if(value)input.value=value;}
async function open(value){if(!value)return;if(window.desktop){const error=await window.desktop.openPath(value);if(error)throw new Error(error);}else{await navigator.clipboard.writeText(value);toast('路径已复制');}}
async function saveConfig(){const p=project(),data=Object.fromEntries(new FormData($('#config-form'))),repairGoal=data.repairGoal;delete data.repairGoal;for(const key of ['appId','rewardedVideoId','interstitialId','bannerId'])data[key]=(data[key]||'').trim();data.applyDisplayName=$('[name=applyDisplayName]').checked;await api('project',{id:p.id,values:{config:data,repairGoal,sdkSource:$('#sdk-path').value.trim(),unityPath:$('#unity-path').value.trim()}});}
$$('.nav').forEach(el=>el.onclick=()=>setView(el.dataset.view));
$$('.tab').forEach(el=>el.onclick=()=>{$$('.tab').forEach(t=>t.classList.toggle('active',t===el));$$('.tab-content').forEach(t=>t.hidden=t.id!==`tab-${el.dataset.tab}`);});
$('#add-project').onclick=()=>$('#add-dialog').showModal();$('#close-dialog').onclick=()=>$('#add-dialog').close();
$('#browse-project').onclick=action(()=>choose('directory',$('#new-project-path')));
let sdkRequest=0;
async function identifySdk(){
  if(!project())return;const id=selected,source=$('#sdk-path').value.trim(),request=++sdkRequest;
  $('#sdk-result').textContent='正在识别接入脚本与官方核心库…';$('#sdk-result').dataset.status='loading';
  try{
    const result=await api('identify-sdk',{id,source});
    if(request!==sdkRequest||id!==selected||source!==$('#sdk-path').value.trim())return;
    $('#sdk-result').textContent=result.message;$('#sdk-result').dataset.status=result.status;
  }catch(error){if(request===sdkRequest&&id===selected){$('#sdk-result').textContent=error.message;$('#sdk-result').dataset.status='invalid';}}
}
$('#browse-sdk').onclick=action(async()=>{await choose('directory',$('#sdk-path'));await identifySdk();});
$('#sdk-path').onchange=identifySdk;
$('#sdk-path').oninput=()=>{sdkRequest++;$('#sdk-result').textContent='路径已修改，点击“重新识别 SDK 目录”查看结果。';$('#sdk-result').dataset.status='pending';};
$('#identify-sdk').onclick=identifySdk;
$('#browse-unity').onclick=action(()=>choose('executable',$('#unity-path')));
$('#browse-codex').onclick=action(()=>choose('executable',$('#settings-form [name=codexPath]')));
$('#add-form').onsubmit=action(async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{const p=await api('projects',{path:$('#new-project-path').value.trim()});selected=p.id;rendered=null;$('#add-dialog').close();await refresh();toast('项目扫描完成');}finally{button.disabled=false;}});
$('#config-form').onsubmit=action(async event=>{event.preventDefault();await saveConfig();await refresh();toast('配置已保存');});
$('#import-params').onclick=action(async()=>{if(!window.desktop)return toast('请在桌面版导入文件，或直接填写参数');const file=await window.desktop.choosePath('parameters');if(!file)return;const data=await api('read-parameter-file',{path:file});for(const [key,value]of Object.entries(data.values)){const input=$(`#config-form [name=${key}]`);if(input)input.value=value;}toast(data.warnings.length?data.warnings.join('；'):'参数已填入，请核对后保存',!!data.warnings.length);});
$$('[data-run]').forEach(el=>el.onclick=action(async()=>{await saveConfig();await api('run',{id:selected,mode:el.dataset.run});await refresh();toast('任务已开始，执行过程可在下方查看');}));
$('#cancel-job').onclick=action(async()=>{await api('cancel',{id:selected});toast('正在停止当前任务');});
$('#open-source').onclick=action(()=>open(project().sourcePath));$('#open-copy').onclick=action(()=>open(project().managedPath));$('#open-report').onclick=action(()=>open(latest().reportDir));$('#open-output').onclick=action(()=>open(project().evidence.package.output));
$('#settings-form').onsubmit=action(async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));for(const key of ['maxRepairRounds','smokeSeconds','unityTimeoutMinutes','codexTimeoutMinutes'])values[key]=Number(values[key]);values.aiEnabled=$('#settings-form [name=aiEnabled]').checked;await api('settings',values);await refresh();await loadEnvironment();toast('设置已保存');});
$('#refresh-env').onclick=loadEnvironment;
$('#reset-copy').onclick=action(async()=>{await api('project',{id:selected,values:{resetCopy:true}});rendered=null;await refresh();toast('已重新扫描原工程；下次执行创建新副本，旧副本和报告仍保留');});
await refresh();for(const [key,value]of Object.entries(state.settings)){const input=$(`#settings-form [name=${key}]`);if(input){if(input.type==='checkbox')input.checked=!!value;else input.value=value;}}
loadEnvironment();setInterval(refresh,2000);
