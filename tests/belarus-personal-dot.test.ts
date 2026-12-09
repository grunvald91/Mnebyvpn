import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {connect} from 'node:tls';
import {once} from 'node:events';
import {createBelarusDotListener} from '../packages/dns-policy/src/personal-dot-listener.ts';
import {makePersonalDoTIdentity} from '../packages/dns-policy/src/personal-dot-identity.ts';
import {belarusPersonalDnsDigest,createBelarusPersonalResolver} from '../packages/dns-policy/src/belarus-personal-dot.ts';

const label='abcdef123456';
const host=label+'.by.mnebyvpn.site';
const ACTIVE='ALLOWED_BY_DIRECT';
function query(name:string,type=1):Buffer{
  const parts=name.split('.').flatMap(s=>[Buffer.from([s.length]),Buffer.from(s)]);
  return Buffer.concat([Buffer.from([3,5,1,0,0,1,0,0,0,0,0,0]),...parts,Buffer.from([0,type>>8,type&255,0,1])]);
}
const video=query('rr1.googlevideo.com');
const code=(wire:Uint8Array)=>wire[3]&15;
function originAnswer(q:Uint8Array):Buffer{
  const header=Buffer.from(q);
  header.writeUInt16BE(0x8180,2);
  header.writeUInt16BE(1,6);
  const type=header.readUInt16BE(header.length-4);
  const data=type===1?Buffer.from([192,0,2,42]):type===28?Buffer.from([0x20,1,0x0d,0xb8,0,0,0,0,0,0,0,0,0,0,0,42]):Buffer.from([0,1,0,0,1,0,3,2,0x68,0x33]);
  return Buffer.concat([header,Buffer.from([0xc0,0x0c,type>>8,type&255,0,1,0,0,0,60,data.length>>8,data.length&255]),data]);
}
function resolver(overrides:Partial<Parameters<typeof createBelarusPersonalResolver>[0]>={}){
  return createBelarusPersonalResolver({
    directIngressIpv4:'203.0.113.89',
    classify:q=>q.name==='www.youtube.com'?'premium':'direct',
    ordinary:async q=>{const reply=Buffer.from(q);reply[2]|=128;return reply;},
    lookupByDigest:async()=>ACTIVE,
    ...overrides,
  });
}
test('BY hostname is exact and domain-separated from the existing personal hostname',()=>{
  const existing=makePersonalDoTIdentity(undefined,new Uint8Array(16).fill(3));
  assert.equal(belarusPersonalDnsDigest(existing.hostname),null);
  const digest=belarusPersonalDnsDigest(existing.label+'.by.mnebyvpn.site');
  assert.match(digest!,/^[a-f0-9]{64}$/);
  assert.notEqual(digest,existing.tokenSha256);
  for(const name of [host+'.',host+'\n','https://'+host,label+'.fi.mnebyvpn.site','by.mnebyvpn.site'])
    assert.equal(belarusPersonalDnsDigest(name),null);
});
test('video and mapped HTTPS names point at the configured DE endpoint; bypass RR types get no answer',async()=>{
  const r=resolver({ordinary:async()=>{throw Error('mapped never uses origin DNS');}});
  for(const name of ['googlevideo.com','rr1.googlevideo.com','www.youtube.com']){
    const a=Buffer.from(await r(host,query(name)));
    assert.equal(code(a),0);
    assert.equal(a.readUInt16BE(6),1);
    assert.deepEqual([...a.subarray(-4)],[203,0,113,89]);
    for(const type of [28,64,65]){
      const no=Buffer.from(await r(host,query(name,type)));
      assert.equal(code(no),0);
      assert.equal(no.readUInt16BE(6),0);
    }
    assert.equal(code(await r(host,query(name,255))),2);
  }
});
test('ordinary domains remain unmodified and the video suffix does not match lookalikes',async()=>{
  let calls=0;
  const r=resolver({ordinary:async q=>{calls++; const reply=Buffer.from(q);reply[2]|=128;return reply;}});
  for(const name of ['example.org','notgooglevideo.com','googlevideo.com.example.org']){
    const q=query(name); const reply=Buffer.from(q);reply[2]|=128;
    assert.deepEqual(await r(host,q),reply);
  }
  assert.equal(calls,3);
  assert.equal(code(await resolver({ordinary:async()=>query('wrong.example')})(host,query('example.org'))),2);
});
test('unknown, legacy, expired, failed, revoked and aborted admissions never resolve',async()=>{
  let calls=0;
  const r=resolver({lookupByDigest:async()=>{calls++;return ACTIVE;}});
  assert.equal(code(await r(label+'.dns.mnebyvpn.site',video)),2);
  const ac=new AbortController();ac.abort();
  assert.equal(code(await r(host,video,ac.signal)),2);
  assert.equal(calls,0);
  for(const status of ['DENY_UNKNOWN','ALLOWED','ALLOWED_SMART_DNS','DENY_EXPIRED']){
    assert.equal(code(await resolver({lookupByDigest:async()=>status})(host,video)),2);
  }
  assert.equal(code(await resolver({lookupByDigest:async()=>{throw Error('offline');}})(host,video)),2);
  assert.equal(code(await resolver({lookupByDigest:async()=>++calls===1?ACTIVE:'DENY_REVOKED'})(host,video)),2);
  assert.equal(calls,2);
});
test('requires a public IPv4 ingress and fails closed on upstream or classifier errors',async()=>{
  for(const address of ['127.0.0.1','10.1.1.1','::1','dns.mnebyvpn.site'])
    assert.throws(()=>resolver({directIngressIpv4:address}));
  const q=query('example.org');
  assert.equal(code(await resolver({classify:()=>{throw Error('policy fault');}})(host,q)),2);
  assert.equal(code(await resolver({ordinary:async()=>{throw Error('origin fault');}})(host,q)),2);
});

test('trusted wildcard DoT on loopback routes BY and rechecks access on an open connection', {timeout:5000}, async()=>{
  const dir=mkdtempSync(join(tmpdir(),'by-dot-'));
  const keyPath=join(dir,'key.pem'),certPath=join(dir,'cert.pem');
  try{
    execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
      '-nodes','-keyout',keyPath,'-out',certPath,'-days','1',
      '-subj','/CN=*.by.mnebyvpn.site','-addext','subjectAltName=DNS:*.by.mnebyvpn.site'],{stdio:'ignore'});
    const key=readFileSync(keyPath),cert=readFileSync(certPath);
    let status=ACTIVE;
    const server=createBelarusDotListener({key,cert,directIngressIpv4:'203.0.113.89',
      lookupByDigest:async digest=>digest===belarusPersonalDnsDigest(host)?status:'DENY_UNKNOWN',
      classify:()=> 'direct',ordinary:async q=>{const a=Buffer.from(q);a[2]|=128;return a;}});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const socket=connect({host:'127.0.0.1',port:address.port,servername:host,ca:cert});
    try{
      await once(socket,'secureConnect');
      assert.equal(socket.authorized,true);
      const send=async()=>{
        const header=Buffer.alloc(2);
        header.writeUInt16BE(video.length);
        const received=once(socket,'data');
        socket.write(Buffer.concat([header,video]));
        const [packet]=await received as [Buffer];
        assert.equal(packet.readUInt16BE(),packet.length-2);
        return packet.subarray(2);
      };
      assert.deepEqual([...(await send()).subarray(-4)],[203,0,113,89]);
      status='DENY_REVOKED';
      assert.equal(code(await send()),2);
    }finally{
      socket.destroy();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('opt-in BY direct YouTube keeps all DNS record types and leaves other mapped services unchanged',async()=>{
  let ordinaryCalls=0;
  const r=resolver({youtubeDirect:true,classify:()=> 'premium',
    ordinary:async q=>{ordinaryCalls++;return originAnswer(q);}});
  const names=['googlevideo.com','rr1.googlevideo.com','www.youtube.com','youtubei.googleapis.com','youtube.googleapis.com','i.ytimg.com','youtu.be','www.youtube-nocookie.com','yt3.ggpht.com','yt3.googleusercontent.com'];
  for(const name of names)for(const type of [1,28,64,65]){
    const q=query(name,type),a=originAnswer(q);
    assert.deepEqual(await r(host,q),a);
  }
  for(const name of ['chatgpt.site','chatgpt.com','gemini.google.com','googlevideo.com.example.org','notgooglevideo.com','notyoutube.com','youtubei.googleapis.com.example.org']){
    const a=Buffer.from(await r(host,query(name)));
    assert.equal(a.readUInt16BE(6),1);
    assert.deepEqual([...a.subarray(-4)],[203,0,113,89]);
  }
  const mixed=query('RR1.GoogleVideo.COM');
  assert.deepEqual(await r(host,mixed),originAnswer(mixed));
  assert.equal(ordinaryCalls,names.length*4+1);
});
test('opt-in BY direct route still requires valid grants and a matching upstream response',async()=>{
  let calls=0;
  const r=resolver({youtubeDirect:true,lookupByDigest:async()=> 'DENY_UNKNOWN',
    ordinary:async q=>{calls++;return q;}});
  assert.equal(code(await r(host,video)),2);
  assert.equal(calls,0);
  assert.equal(code(await resolver({youtubeDirect:true,ordinary:async()=>query('wrong.example')})(host,video)),2);
  assert.equal(code(await resolver({youtubeDirect:true,lookupByDigest:async()=>++calls===1?ACTIVE:'DENY_REVOKED'})(host,video)),2);
  assert.equal(calls,2);
});

test('direct option rejects truncated and mismatched DNS responses; proxy remains default',async()=>{
  for(const change of [(a:Buffer)=>a.writeUInt16BE(0x8380,2),(a:Buffer)=>a.writeUInt16BE(0xffff,0)]){
    const r=resolver({youtubeDirect:true,ordinary:async q=>{const a=originAnswer(q);change(a);return a;}});
    assert.equal(code(await r(host,video)),2);
  }
  for(const youtubeDirect of [undefined,false]){
    const r=resolver({youtubeDirect,ordinary:async()=>{throw Error('must not use origin');}});
    const a=Buffer.from(await r(host,video));
    assert.deepEqual([...a.subarray(-4)],[203,0,113,89]);
  }
});

test('offline release and rollback preserve simulated grants and non-video policy',async()=>{
  const digest=belarusPersonalDnsDigest(host)!;
  const grants=new Map([[digest,ACTIVE]]);
  const other=query('chatgpt.site');
  const unknown='123456abcdef.by.mnebyvpn.site';
  const base={lookupByDigest:async (key:string)=>grants.get(key)??'DENY_UNKNOWN',
    classify:()=> 'premium' as const,ordinary:async (q:Uint8Array)=>originAnswer(q)};
  const original=resolver(base);
  const oldVideo=await original(host,video);
  const oldOther=await original(host,other);
  const updated=resolver({...base,youtubeDirect:true});
  assert.deepEqual(await updated(host,video),originAnswer(video));
  assert.deepEqual(await updated(host,other),oldOther);
  assert.equal(code(await updated(unknown,video)),2);
  const restored=resolver({...base,youtubeDirect:false});
  assert.deepEqual(await restored(host,video),oldVideo);
  assert.deepEqual(await restored(host,other),oldOther);
  assert.equal(grants.get(digest),ACTIVE);
  grants.set(digest,'DENY_REVOKED');
  for(const instance of [original,updated,restored]){
    assert.equal(code(await instance(host,video)),2);
    assert.equal(code(await instance(host,other)),2);
  }
});
