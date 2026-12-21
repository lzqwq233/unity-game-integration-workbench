import {walk} from '../lib/files.mjs';
import {spawnSync} from 'node:child_process';
for(const root of ['lib','desktop','scripts','ui','test']){
  for await(const file of walk(root)){if(!/\.(mjs|cjs|js)$/.test(file))continue;const result=spawnSync(process.execPath,['--check',`${root}/${file}`],{stdio:'inherit'});if(result.status!==0)process.exit(1);}
}
console.log('所有 JavaScript 语法检查通过');
