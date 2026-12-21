import path from 'node:path';
import {Workbench} from '../lib/engine.mjs';
const app=await new Workbench(path.resolve(process.env.GW_DATA_DIR||'.workbench')).init();
const p=await app.addProject('D:/ALGC/unity/project/Ady/GoClimb_-main/goclimb_');
app.on('log',entry=>console.log(entry.text));
app.on('change',()=>{const j=app.state.jobs[0];if(j)console.log(`[${j.status}] ${j.stage}`);});
const j=await app.start(p.id,process.argv[2]||'full');
while(app.running.size)await new Promise(r=>setTimeout(r,1000));
console.log(JSON.stringify(j,null,2));process.exitCode=j.status==='completed'?0:1;
