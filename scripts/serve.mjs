import {startServer} from '../lib/server.mjs';
const app=await startServer({dataDir:process.env.GW_DATA_DIR});
console.log(`游戏接入工作台：${app.url}`);
process.on('SIGINT',()=>{for(const {controller}of app.engine.running.values())controller.abort();app.server.close(()=>process.exit(0));});
