/** Private framed meter endpoint. No HTTP, public listeners or implicit key
 * lookup. Each socket is scoped to a single reviewed replacement identity.
 */
import {createServer,type Server,type Socket} from 'node:net';
import {lstat,chmod} from 'node:fs/promises';
import {dirname} from 'node:path';
import type {KeyObject} from 'node:crypto';
import {handleReplacementMeterRequest,type ReplacementMeterPin,type MeterDatabase} from './replacement-dns-meter-rpc.ts';
const MAX=4096;
export function parseReplacementMeterFrame(raw:Buffer):unknown{
 if(!Buffer.isBuffer(raw)||raw.length<1||raw.length>MAX||raw.includes(10)||raw.includes(13))throw Error('Invalid replacement meter frame');
 const text=raw.toString('utf8');
 if(!Buffer.from(text,'utf8').equals(raw))throw Error('Invalid UTF-8');
 const obj:unknown=JSON.parse(text);
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||JSON.stringify(obj)!==text)throw Error('Noncanonical meter frame');
 return obj;
}
export function replacementMeterHandler(pin:ReplacementMeterPin,key:KeyObject,db:MeterDatabase,clock:()=>number=Date.now){
 return async (raw:Buffer):Promise<Buffer>=>{
  const result=await handleReplacementMeterRequest(parseReplacementMeterFrame(raw),pin,key,db,clock);
  const frame=Buffer.from(JSON.stringify(result)+'\n');
  if(frame.length>MAX+1)throw Error('Oversize meter response');
  return frame;
 };
}
async function privateDirectory(path:string){
 const st=await lstat(path);
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.geteuid?.()||(st.mode&0o077)!==0)throw Error('Unprotected meter socket directory');
}
/** The existing independently authenticated local SSH private forwarding is
 * responsible for reaching this endpoint. The application never opens TCP.
 */
export async function listenReplacementMeterUnix(pin:ReplacementMeterPin,key:KeyObject,db:MeterDatabase,
 path='/run/mneby-replacement-dns-controller/'+pin.nodeId+'.sock'):Promise<Server>{
 if(!/^rebuild-(fi|de)-[a-z0-9]{4,16}$/.test(pin.nodeId)||path!=='/run/mneby-replacement-dns-controller/'+pin.nodeId+'.sock')
  throw Error('Unexpected private replacement meter path');
 await privateDirectory(dirname(path));
 try{await lstat(path);throw Error('Meter socket already exists');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 const handler=replacementMeterHandler(pin,key,db);
 let active=0;
 const server=createServer((socket:Socket)=>{
  if(active>=32){socket.destroy();return;}active++;
  let handled=false,body=Buffer.alloc(0);
  socket.setTimeout(5000,()=>socket.destroy());
  socket.once('close',()=>{active--;});
  socket.on('error',()=>socket.destroy());
  socket.on('data',async chunk=>{
   if(handled){socket.destroy();return;}
   if(body.length+chunk.length>MAX+1){socket.destroy();return;}
   body=Buffer.concat([body,chunk]);
   const i=body.indexOf(10);
   if(i<0)return;
   handled=true;
   if(i!==body.length-1){socket.destroy();return;}
   socket.pause();
   try{const result=await handler(body.subarray(0,i));if(!socket.destroyed)socket.end(result);}
   catch{socket.destroy();}
  });
 });
 try{
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(path,()=>{server.removeListener('error',reject);resolve();});});
  await chmod(path,0o600);
  const st=await lstat(path);if(!st.isSocket()||st.uid!==process.geteuid?.()||(st.mode&0o077)!==0)throw Error('Unprotected meter socket');
  return server;
 }catch(e){server.close();throw e;}
}
