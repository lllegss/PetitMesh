import {networkInterfaces} from 'node:os';
import {randomBytes, randomInt} from 'node:crypto';
import {createServer, request} from 'node:http';
import {once} from 'node:events';

const minute=60000;
const localIP=/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
function networks() {
  const list=[];
  for (const [name,items] of Object.entries(networkInterfaces())) {
    for (const {address,family,internal,netmask} of items) {
      if (family==='IPv4' && !internal && localIP.test(address)) list.push({name,address,netmask});
    }
  }
  return list.sort((a,b)=>Number(/virtual|vEthernet|VMware/i.test(a.name))-Number(/virtual|vEthernet|VMware/i.test(b.name)));
}
function sameSubnet(peer,{address,netmask}) {
  const source=peer.split('.'), host=address.split('.');
  return source.length===4 && netmask.split('.').every((mask,i)=>(source[i]&mask)===(host[i]&mask));
}
function json(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
}
async function body(req) {
  if (req.headers['content-type']?.split(';')[0]!=='application/json') return null;
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    if ((size+=chunk.length)>1024) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)); } catch { return null; }
}

// Only the editor and operations for one workspace cross this listener.
// Never relay a client-supplied URL, cookies, auth headers or filesystem paths.
const assets=new Set(['/','/i18n.mjs','/en.mjs','/help.mjs','/editor.mjs','/viewer.mjs','/brush.mjs','/devices.mjs','/style.css',
  '/geometry.mjs','/OrbitControls.js','/three.module.js','/three.core.min.js']);
const allowed={
  GET:/^(base|workspace|proposals|proposals\/proposal-[a-f0-9-]{36}|references\/req-[a-f0-9-]{36}|screenshots\/req-[a-f0-9-]{36}\/[1-9])$/,
  POST:/^(stroke|masks|clear-mask|undo|redo|requests|accept|reject)$/,
  PUT:/^selection$/
};
function relay(req,res,port,path) {
  const headers={origin:'http://127.0.0.1:'+port};
  const from=req.headers['x-mesh-from'];
  if (/^(base|[a-f0-9-]{36}\.\d{1,16})$/.test(from)) headers['x-mesh-from']=from;
  if (req.method!=='GET') headers['content-type']='application/json';
  if (/\bgzip\b/.test(req.headers['accept-encoding']??'')) headers['accept-encoding']='gzip';
  const proxy=request({host:'127.0.0.1',port,path,method:req.method,headers},reply=>{
    res.writeHead(reply.statusCode,reply.headers);
    reply.pipe(res);
  });
  proxy.setTimeout(30000,()=>proxy.destroy());
  proxy.on('error',()=>{
    if (!res.headersSent) json(res,502,{error:'studio_offline'});
    else res.destroy();
  });
  res.on('close',()=>proxy.destroy());
  req.pipe(proxy);
}

// Invoked exclusively by the local PC endpoint. No network socket exists until start.
export function deviceHost(server,{interfaces=networks}={}) {
  let session=null, starting=false;
  const stop=()=>{
    if (!session) return;
    clearInterval(session.timer);
    session.listener.close();
    session.listener.closeAllConnections();
    session=null;
  };
  server.on('close',stop);
  function expires(s) {
    return Math.min(s.started+4*60*minute,s.token ? s.last+15*minute : s.started+5*minute);
  }
  function status() {
    const s=session;
    if (!s) return {active:false,networks:interfaces().map(({name,address})=>({name,address}))};
    const paired=!!s.token;
    return {active:true,paired,online:paired && Date.now()-s.last<8000,expires:expires(s),
      modelKey:s.key,name:s.name,address:s.origin+'/',...(paired ? {} : {code:s.code,qr:s.qr})};
  }
  async function mobile(s,req,res) {
    const deny=(n=403,error='not_allowed')=>json(res,n,{error});
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Referrer-Policy','no-referrer');
    if (session!==s || Date.now()>=expires(s) || !sameSubnet(req.socket.remoteAddress,s.network) ||
        req.headers.host!==s.origin.slice(7) || (req.headers.origin && req.headers.origin!==s.origin)) return deny();
    const path=req.url;
    if (req.method==='GET' && path==='/') {
      res.writeHead(302,{Location:'/?join','Cache-Control':'no-store'});
      return res.end();
    }
    if (req.method==='GET' && path==='/?join') return relay(req,res,s.port,'/');
    if (req.method==='GET' && assets.has(path)) return relay(req,res,s.port,path);
    if (req.method!=='GET' && (req.headers.origin!==s.origin ||
        req.headers['content-type']?.split(';')[0]!=='application/json')) return deny();
    if (req.method==='POST' && path==='/join') {
      const input=await body(req);
      if (s!==session || s.token || Date.now()>=expires(s)) return deny(409,'already_paired');
      if (s.attempts>=5) return deny(429,'try_again');
      if (!input || (input.code!==s.code && input.code!==s.secret)) {
        s.attempts++;
        return deny(401,'wrong_code');
      }
      s.token=randomBytes(32).toString('hex');
      s.last=Date.now();
      return json(res,200,{token:s.token});
    }
    if (!s.token || req.headers.authorization!=='Bearer '+s.token) return deny(401,'pair_required');
    const resource=path.startsWith('/api/v1/') && path.slice(8);
    if (!resource || !allowed[req.method]?.test(resource)) return deny();
    s.last=Date.now();
    relay(req,res,s.port,s.prefix+resource);
  }
  return async function devices(req,res) {
    const port=server.address().port, origin='http://127.0.0.1:'+port;
    if (req.headers.host!=='127.0.0.1:'+port || (req.headers.origin && req.headers.origin!==origin))
      return json(res,403,{error:'local_only'});
    if (req.method==='GET') return json(res,200,status());
    if (req.method!=='POST' || req.headers.origin!==origin) return json(res,403,{error:'origin_required'});
    const input=await body(req);
    if (starting) return json(res,409,{error:'device_busy'});
    if (input?.action==='stop') {
      stop();
      return json(res,200,status());
    }
    if (session) return json(res,409,{error:'device_busy'});
    const key=input?.modelKey;
    const network=interfaces().find(i=>i.address===input?.address);
    if (input?.action!=='start' || !network || typeof key!=='string' || (key!=='' && !/^[a-f0-9-]{36}$/.test(key)))
      return json(res,400,{error:'bad_network'});
    starting=true;
    let listener;
    try {
      const prefix='/api/v1/'+(key ? 'models/'+key+'/' : '');
      const r=await fetch(origin+prefix+'scene',{redirect:'error',signal:AbortSignal.timeout(5000)});
      if (!r.ok) return json(res,404,{error:'missing_model'});
      const {model}=await r.json();
      const {default:qrCode}=await import('qrcode-generator');
      const s={port,key,prefix,network,name:model?.name??'サンプル曲面',attempts:0,
        code:String(randomInt(10000000,100000000)),secret:randomBytes(24).toString('base64url')};
      listener=createServer({requestTimeout:30000,headersTimeout:10000},(req,res)=>{
        mobile(s,req,res).catch(()=>res.destroy());
      });
      listener.listen(0,network.address);
      await once(listener,'listening');
      if (!server.listening || res.destroyed) throw new Error('cancelled');
      s.origin='http://'+network.address+':'+listener.address().port;
      const qr=qrCode(0,'M');
      qr.addData(s.origin+'/?join#'+s.secret);
      qr.make();
      s.qr=qr.createDataURL(6,24);
      s.listener=listener;
      s.started=Date.now();
      s.timer=setInterval(()=>{if (session===s && Date.now()>=expires(s)) stop();},1000).unref();
      session=s;
      json(res,200,status());
    } catch {
      listener?.close();
      if (!res.destroyed) json(res,503,{error:'device_unavailable'});
    } finally { starting=false; }
  };
}
