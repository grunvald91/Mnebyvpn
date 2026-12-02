import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {connect as connectTls} from 'node:tls';
import {once} from 'node:events';
import {createServer as createTcpServer,type AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import {createPersonalDotListener,queryLoopbackDnsTcp} from '../packages/dns-policy/src/personal-dot-listener.ts';

const dir=mkdtempSync(join(tmpdir(),'dot-private-'));
const keyFile=join(dir,'key.pem'),certFile=join(dir,'cert.pem');
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
  '-keyout',keyFile,'-out',certFile,'-days','1',
  '-subj','/CN=*.dns.mnebyvpn.site','-addext','subjectAltName=DNS:*.dns.mnebyvpn.site'],
  {stdio:'ignore'});
const key=readFileSync(keyFile),cert=readFileSync(certFile);
process.once('exit',()=>rmSync(dir,{recursive:true,force:true}));
const hostname='abcdefghijkl.dns.mnebyvpn.site';

function request(domain:string):Buffer{
  const header=Buffer.alloc(12);
  header.writeUInt16BE(42,0);header.writeUInt16BE(0x0100,2);header.writeUInt16BE(1,4);
  const labels=domain.split('.').map(x=>Buffer.concat([Buffer.from([x.length]),Buffer.from(x)]));
  return Buffer.concat([header,...labels,Buffer.from([0,0,1,0,1])]);
}
function answer(q:Uint8Array):Uint8Array{
  const a=Buffer.from(q);a.writeUInt16BE(0x8180,2);return a;
}
function frame(q:Uint8Array):Buffer{
  const f=Buffer.alloc(q.length+2);f.writeUInt16BE(q.length,0);f.set(q,2);return f;
}
test('personal DoT server accepts framed TLS requests, meters mapped only and disables rotated identity',async()=>{
  let known=true,debits=0,direct=0,mapped=0,dbOutage=false,clock=1000;
  const db={query:async(sql:string)=>{
    if(dbOutage)throw Error('temporary database outage');
    if(sql.includes('recognize_personal_dns_credential'))return{rows:[{known}]};
    if(sql.includes('reserve_personal_dns_query')){return{rows:[{verdict:'RESERVED'}]};}
    if(sql.includes('finish_personal_dns_query')){debits++;return{rows:[{verdict:'SETTLED'}]};}
    throw Error('unexpected SQL');
  }} as unknown as Pick<Pool,'query'>;
  const server=createPersonalDotListener({key,cert,db,now:()=>clock,queryTimeoutMs:2000,
    classify:q=>q.name==='claude.ai'?'premium':'direct',
    mapped:async q=>{mapped++;return answer(q);},
    direct:async q=>{direct++;return answer(q);},
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as AddressInfo).port;
  const sock=connectTls({host:'127.0.0.1',port,servername:hostname,rejectUnauthorized:false});
  sock.on('error',()=>{});
  try{
    await once(sock,'secureConnect');
    const reads:Buffer[]=[];
    sock.on('data',(chunk:Buffer)=>reads.push(chunk));
    async function send(q:Buffer):Promise<void>{
      sock.write(frame(q));
      for(let i=0;i<70;i++){
        if(reads.reduce((n,b)=>n+b.length,0)>=q.length+2)return;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      throw Error('DNS/TLS response timeout');
    }
    await send(request('example.org'));
    assert.equal(direct,1);assert.equal(debits,0);
    reads.length=0;
    await send(request('claude.ai'));
    assert.equal(mapped,1);assert.equal(debits,1);
    reads.length=0;
    dbOutage=true;
    // A recent authorization cache does not authorize premium DNS during
    // an outage. Return SERVFAIL, never the direct real origin IP.
    await send(request('claude.ai'));
    const fail=Buffer.concat(reads);
    assert.equal(fail.readUInt16BE(2+2),0x8182);
    assert.equal(mapped,1);assert.equal(direct,1);assert.equal(debits,1);
    reads.length=0;
    await send(request('example.org'));
    assert.equal(direct,2,'ordinary websites stay direct during grace');
    reads.length=0;
    dbOutage=false;
    known=false; // Rotation becomes visible at the next 60s recheck.
    clock+=60000;
    sock.write(frame(request('example.org')));
    await once(sock,'close');
    assert.equal(direct,2);assert.equal(debits,1);
  }finally{
    sock.destroy();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

test('60-second authorization cache still settles each successful premium DNS answer',async()=>{
  let clock=1000,recognitions=0,reservations=0,settlements=0,mapped=0,direct=0;
  const db={query:async(sql:string)=>{
    if(sql.includes('recognize_personal_dns_credential')){
      recognitions++;return{rows:[{known:true}]};
    }
    if(sql.includes('reserve_personal_dns_query')){
      reservations++;return{rows:[{verdict:'RESERVED'}]};
    }
    if(sql.includes('finish_personal_dns_query')){
      settlements++;return{rows:[{verdict:'SETTLED'}]};
    }
    throw Error('unexpected SQL');
  }} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,now:()=>clock,queryTimeoutMs:2000,
    classify:q=>q.name==='claude.ai'?'premium':'direct',
    // Simulate an upstream DNS cache returning a repeatable answer.
    mapped:async q=>{mapped++;return answer(q);},
    direct:async q=>{direct++;return answer(q);},
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',
    port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    async function send(domain:string):Promise<void>{
      const reply=once(socket,'data');
      socket.write(frame(request(domain)));
      await reply;
    }
    await send('claude.ai');
    assert.deepEqual([recognitions,reservations,settlements,mapped],[1,1,1,1]);
    // A cached identity and a cached upstream DNS answer still count separately.
    await send('claude.ai');
    assert.deepEqual([recognitions,reservations,settlements,mapped],[1,2,2,2]);
    clock=60999; // 59,999ms since first authorization
    await send('example.org');
    assert.equal(recognitions,1);
    assert.equal(direct,1);
    clock=61000; // exactly 60 seconds: compulsory revalidation
    await send('claude.ai');
    assert.deepEqual([recognitions,reservations,settlements,mapped],[2,3,3,3]);
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});

test('cached authorization does not bypass premium quota denial',async()=>{
  let clock=1000,recognitions=0,reservations=0,settlements=0,mapped=0,direct=0;
  const db={query:async(sql:string)=>{
    if(sql.includes('recognize_personal_dns_credential')){
      recognitions++;return{rows:[{known:true}]};
    }
    if(sql.includes('reserve_personal_dns_query')){
      reservations++;return{rows:[{verdict:reservations===1?'RESERVED':'DENY_QUOTA'}]};
    }
    if(sql.includes('finish_personal_dns_query')){
      settlements++;return{rows:[{verdict:'SETTLED'}]};
    }
    throw Error('unexpected SQL');
  }} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,now:()=>clock,queryTimeoutMs:2000,
    classify:q=>q.name==='claude.ai'?'premium':'direct',
    mapped:async q=>{mapped++;return answer(q);},
    direct:async q=>{direct++;return answer(q);},
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',
    port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    for(let i=0;i<2;i++){
      const reply=once(socket,'data');
      socket.write(frame(request('claude.ai')));
      const [data]=await reply;
      assert.equal(data.readUInt16BE(4)&15,i===0?0:2);
    }
    assert.deepEqual([recognitions,reservations,settlements,mapped,direct],[1,2,1,1,0]);
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});

test('local TCP DNS resolver rejects same-ID reply for wrong domain',async()=>{
  const mock=createTcpServer(socket=>{
    let received=Buffer.alloc(0);
    socket.on('data',(chunk:Buffer)=>{
      received=Buffer.concat([received,chunk]);
      if(received.length<2)return;
      const size=received.readUInt16BE(0);
      if(received.length<size+2)return;
      // Same DNS transaction ID 42, but wrong answer question.
      socket.end(frame(answer(request('wrong.example'))));
    });
  });
  await new Promise<void>(resolve=>mock.listen(0,'127.0.0.1',resolve));
  try{
    const port=(mock.address() as AddressInfo).port;
    await assert.rejects(
      queryLoopbackDnsTcp({host:'127.0.0.1',port},request('claude.ai')),
      /Unmatched or invalid DNS answer/,
    );
  }finally{
    await new Promise<void>(resolve=>mock.close(()=>resolve()));
  }
});

test('two known certificate SANs never substitute for an actual wildcard SAN',()=>{
  const limitedKeyFile=join(dir,'limited-key.pem');
  const limitedCertFile=join(dir,'limited-cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
    '-keyout',limitedKeyFile,'-out',limitedCertFile,'-days','1',
    '-subj','/CN=aaaaaaaaaaaa.dns.mnebyvpn.site',
    '-addext','subjectAltName=DNS:aaaaaaaaaaaa.dns.mnebyvpn.site,DNS:bbbbbbbbbbbb.dns.mnebyvpn.site'],
    {stdio:'ignore'});
  assert.throws(()=>createPersonalDotListener({
    key:readFileSync(limitedKeyFile),cert:readFileSync(limitedCertFile),
    db:{} as Pick<Pool,'query'>,classify:()=> 'direct',
    mapped:async()=>new Uint8Array(),direct:async()=>new Uint8Array(),
  }),/wildcard SAN/);
});

test('short DB outage grace expires and never becomes an open resolver',async()=>{
  let offline=false,clock=1000;
  const db={query:async()=>{
    if(offline)throw Error('database unavailable');
    return{rows:[{known:true}]};
  }} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,now:()=>clock,queryTimeoutMs:2000,
    classify:()=> 'direct',
    mapped:async()=>{throw Error('premium must never be used');},
    direct:async q=>answer(q),
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    const reply=once(socket,'data');
    socket.write(frame(request('example.org')));
    await reply;
    offline=true;clock=1000+90001;
    const closing=once(socket,'close');
    socket.write(frame(request('example.org')));
    await closing;
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});

test('personal hostname enforces a bounded 60-query burst',async()=>{
  const db={query:async()=>({rows:[{known:true}]})} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,now:()=>1000,queryTimeoutMs:2000,
    classify:()=> 'direct',
    mapped:async()=>{throw Error('premium must never be used');},
    direct:async q=>answer(q),
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    for(let i=0;i<60;i++){
      const reply=once(socket,'data');
      socket.write(frame(request('example.org')));
      await reply;
    }
    const closing=once(socket,'close');
    socket.write(frame(request('example.org')));
    await closing;
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});

test('listener refuses certificate not covering the customer wildcard',()=>{
  assert.throws(()=>createPersonalDotListener({
    key,cert:Buffer.from('not a certificate'),db:{} as Pick<Pool,'query'>,
    classify:()=> 'direct',mapped:async()=>new Uint8Array(),
    direct:async()=>new Uint8Array(),
  }));
});


test('Smart DNS owner remains authenticated as owner and video A reaches mapped DNS',async()=>{
  let checks=0,customerQueries=0,mapped=0,direct=0,allowed=true;
  const db={query:async()=>{customerQueries++;throw Error('owner must not use paid customer quota');}} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,queryTimeoutMs:2000,
    ownerLinkStatus:async()=>{checks++;return allowed?'ALLOWED_SMART_DNS':'DENY_INACTIVE';},
    classify:()=> 'direct',
    mapped:async q=>{mapped++;return answer(q);},
    direct:async q=>{direct++;return answer(q);},
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',
    port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    let reply=once(socket,'data');
    socket.write(frame(request('rr1---sn-gxuo03g-ig3s.googlevideo.com')));
    await reply;
    assert.equal(mapped,1);
    assert.equal(direct,0);
    assert.equal(customerQueries,0);
    assert.ok(checks>=3,'owner status check at handshake and around DNS resolution');
    reply=once(socket,'data');
    socket.write(frame(request('example.org')));
    await reply;
    assert.equal(direct,1);
    allowed=false;
    reply=once(socket,'data');
    socket.write(frame(request('rr1---sn-gxuo03g-ig3s.googlevideo.com')));
    const [revoked]=await reply;
    const wire=Buffer.from(revoked);
    assert.equal(wire.readUInt16BE(4)&15,2,'revocation must give SERVFAIL');
    assert.equal(mapped,1);
    assert.equal(customerQueries,0);
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});

test('pipelined queries resolve concurrently without head-of-line blocking',async()=>{
  const db={query:async()=>({rows:[{known:true}]})} as unknown as Pick<Pool,'query'>;
  const listener=createPersonalDotListener({
    key,cert,db,queryTimeoutMs:2000,
    classify:()=> 'direct',
    mapped:async()=>{throw Error('unexpected');},
    direct:async q=>{
      const id=Buffer.from(q).readUInt16BE(0);
      if(id===101)await new Promise(resolve=>setTimeout(resolve,160));
      return answer(q);
    },
  });
  await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const socket=connectTls({host:'127.0.0.1',
    port:(listener.address() as AddressInfo).port,
    servername:hostname,rejectUnauthorized:false});
  socket.on('error',()=>{});
  try{
    await once(socket,'secureConnect');
    const q1=request('slow.example.org');q1.writeUInt16BE(101,0);
    const q2=request('fast.example.org');q2.writeUInt16BE(102,0);
    const receivedIds:number[]=[];
    let buf=Buffer.alloc(0);
    const done=new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Timed out waiting for pipelined replies')),1500);
      socket.on('data',(chunk:Buffer)=>{
        buf=Buffer.concat([buf,chunk]);
        while(buf.length>=2&&buf.length>=buf.readUInt16BE(0)+2){
          const n=buf.readUInt16BE(0);
          receivedIds.push(buf.subarray(2,n+2).readUInt16BE(0));
          buf=buf.subarray(n+2);
          if(receivedIds.length===2){clearTimeout(timer);resolve();}
        }
      });
    });
    socket.write(Buffer.concat([frame(q1),frame(q2)]));
    await done;
    assert.deepEqual(receivedIds,[102,101]);
  }finally{
    socket.destroy();
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
  }
});
