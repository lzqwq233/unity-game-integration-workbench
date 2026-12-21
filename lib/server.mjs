import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Workbench} from './engine.mjs';
import {parseParameters} from './parameters.mjs';
import {within} from './files.mjs';

const uiRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../ui');
export async function startServer({dataDir,port=0}={}){
  const engine=await new Workbench(dataDir||path.resolve('.workbench')).init();
  const token=crypto.randomBytes(32).toString('hex');const clients=new Set();
  const broadcast=()=>{for(const res of clients)res.write(`data: ${JSON.stringify({type:'change'})}\n\n`);};
  engine.on('change',broadcast);engine.on('log',broadcast);
  const server=http.createServer(async(req,res)=>{
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
    const send=(code,data)=>{res.writeHead(code,headers);res.end(JSON.stringify(data));};
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      if(!/^127\.0\.0\.1:\d+$/.test(req.headers.host||'')||req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'仅允许本机工作台访问'});
      if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)return send(403,{error:'来源不允许'});
      if(url.pathname.startsWith('/api/')){
        if(req.headers['x-workbench-token']!==token)return send(403,{error:'会话已失效，请刷新工作台'});
        let body={};if(req.method==='POST'){
          let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>2000000)throw new Error('请求超过 2 MB');parts.push(chunk);}body=JSON.parse(Buffer.concat(parts).toString('utf8')||'{}');
        }
        if(req.method==='GET'&&url.pathname==='/api/state')return send(200,engine.snapshot());
        if(req.method==='GET'&&url.pathname==='/api/environment')return send(200,await engine.environment());
        if(req.method==='POST'&&url.pathname==='/api/projects')return send(200,await engine.addProject(body.path));
        if(req.method==='POST'&&url.pathname==='/api/project')return send(200,await engine.updateProject(body.id,body.values));
        if(req.method==='POST'&&url.pathname==='/api/identify-sdk')return send(200,await engine.identifySdk(body.id,body.source));
        if(req.method==='POST'&&url.pathname==='/api/parameters')return send(200,parseParameters(body.text));
        if(req.method==='POST'&&url.pathname==='/api/settings')return send(200,await engine.settings(body));
        if(req.method==='POST'&&url.pathname==='/api/run')return send(200,await engine.start(body.id,body.mode));
        if(req.method==='POST'&&url.pathname==='/api/cancel')return send(200,await engine.cancel(body.id));
        if(req.method==='POST'&&url.pathname==='/api/read-parameter-file'){
          if(!/\.(txt|json)$/i.test(body.path))throw new Error('请选择 txt 或 json 参数文件');
          const buffer=await fs.readFile(body.path);if(buffer.length>1000000)throw new Error('参数文件超过 1 MB');
          let text;if(buffer[0]===0xff&&buffer[1]===0xfe)text=buffer.subarray(2).toString('utf16le');else {text=new TextDecoder('utf-8',{fatal:false}).decode(buffer);if(text.includes('\ufffd'))text=new TextDecoder('gb18030').decode(buffer);}
          return send(200,{text,...parseParameters(text)});
        }
        return send(404,{error:'接口不存在'});
      }
      if(req.method!=='GET')return send(405,{error:'请求方式不允许'});
      const rel=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1));
      const file=within(uiRoot,rel);let data=await fs.readFile(file);
      if(rel==='index.html')data=Buffer.from(data.toString('utf8').replace('__SESSION_TOKEN__',token));
      const type={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream';
      res.writeHead(200,{...headers,'Content-Type':type,'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});res.end(data);
    }catch(error){if(!res.headersSent)send(400,{error:error.message});else res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return {engine,server,url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}
