import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {Pool} from 'pg';

test('catalog-only stage web incurs no support privileges; enabled support retains 30-day cleanup',async()=>{
  assert.equal(process.env.STAGE_WEB_FIXTURE_ONLY,'yes');
  assert.equal(process.env.PGHOST,'127.0.0.1');
  const dbName=process.env.PGDATABASE||'mnebyvpn_test';
  const dbUrl='postgresql://'+(process.env.PGUSER||'test')+':'+(process.env.PGPASSWORD||'test')+
    '@127.0.0.1:'+(process.env.PGPORT||'5432')+'/'+dbName;
  const admin=new Pool({connectionString:dbUrl,max:2});
  const plan='stage_fixture_catalog', oldId=randomUUID(), newId=randomUUID();
  const opaque=randomBytes(32).toString('base64url'), sha=createHash('sha256').update(opaque).digest('hex');
  const cookie='mnebyvpn_support='+newId+'.'+opaque;
  let child:ReturnType<typeof spawn>|undefined;
  const stop=async()=>{
    if(child&&child.exitCode===null){
      const exited=once(child,'exit');child.kill('SIGTERM');await exited;
    }
    child=undefined;
  };
  async function launch(url:string,enabled:boolean){
    const sock=createServer();
    await new Promise<void>(resolve=>sock.listen(0,'127.0.0.1',resolve));
    const address=sock.address();if(!address||typeof address==='string')throw Error('no port');
    const port=address.port;
    await new Promise<void>(resolve=>sock.close(()=>resolve()));
    const origin='http://127.0.0.1:'+port;
    let errors='';
    child=spawn(process.execPath,['--experimental-strip-types','apps/web/src/server.ts'],{
      cwd:fileURLToPath(new URL('../../',import.meta.url)),stdio:['ignore','ignore','pipe'],
      env:{PATH:process.env.PATH,HOME:process.env.HOME,WEB_PORT:String(port),MNEBYVPN_ENV:'offline-test',
        WEB_BASE_URL:origin,WEB_SESSION_SECRET:'synthetic-fixture-secret-'.repeat(3),
        DATABASE_URL:url,WEB_CHECKOUT_ENABLED:'0',WEB_TRIAL_ENABLED:'no',
        WEB_PRODAMUS_WEBHOOK_ENABLED:'no',WEB_PAYMENT_PROVIDER_TESTED:'no',
        ...(enabled?{SUPPORT_TELEGRAM_OPERATOR_ID:'111111',SUPPORT_BRIDGE_SECRET:'a'.repeat(64)}:{})},
    });
    child.stderr?.on('data',(x:Buffer)=>errors+=x.toString());
    for(let i=0;i<80;i++){
      try {if((await fetch(origin+'/healthz',{signal:AbortSignal.timeout(300)})).ok)return origin;}catch{}
      if(child.exitCode!==null)break;
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error('fixture web failed to become ready: '+errors.slice(-2000));
  }
  try{
    await admin.query("CREATE ROLE stage_web_catalog_fixture LOGIN PASSWORD 'synthetic-fixture-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT");
    await admin.query('GRANT USAGE ON SCHEMA public TO stage_web_catalog_fixture');
    await admin.query('GRANT SELECT ON billing_plans TO stage_web_catalog_fixture');
    await admin.query("INSERT INTO billing_plans(id,product,title,duration_seconds,rub_minor,enabled) VALUES($1,'vpn','Synthetic fixture',86400,100,true)",[plan]);
    await admin.query("INSERT INTO website_support_tickets(id,token_sha256,contact,question,created_at) VALUES($1,$2,'@fixture','Synthetic test support',clock_timestamp()-interval '31 days'),($3,$2,'@fixture','Synthetic test support',clock_timestamp())",[oldId,sha,newId]);
    const fresh=new URL(dbUrl);fresh.username='stage_web_catalog_fixture';fresh.password='synthetic-fixture-only';
    const origin=await launch(fresh.toString(),false);
    const catalog=await fetch(origin+'/api/plans');
    assert.equal(catalog.status,200);
    assert.equal((await catalog.json() as any).checkoutEnabled,false);
    assert.deepEqual(await(await fetch(origin+'/api/support/status')).json(),{available:false});
    const ticket=await fetch(origin+'/api/support/ticket',{headers:{Cookie:cookie}});
    assert.equal(ticket.status,200);assert.deepEqual(await ticket.json(),{status:'NONE'});
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM website_support_tickets WHERE id=$1',[oldId])).rows[0].n,1);
    const priv=await admin.query("SELECT has_table_privilege('stage_web_catalog_fixture','website_support_tickets','DELETE') AS d,has_table_privilege('stage_web_catalog_fixture','website_support_tickets','SELECT') AS s");
    assert.equal(priv.rows[0].d,false);assert.equal(priv.rows[0].s,false);
    await stop();
    // Tokenless support with genuine local fixture bridge key; no outbound Telegram requests.
    const enabled=await launch(dbUrl,true);
    assert.deepEqual(await(await fetch(enabled+'/api/support/status')).json(),{available:true});
    const kept=await fetch(enabled+'/api/support/ticket',{headers:{Cookie:cookie}});
    assert.equal(kept.status,200);assert.equal((await kept.json() as any).status,'PENDING');
    for(let i=0;i<25;i++){
      if((await admin.query('SELECT count(*)::int AS n FROM website_support_tickets WHERE id=$1',[oldId])).rows[0].n===0)break;
      await new Promise(r=>setTimeout(r,80));
    }
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM website_support_tickets WHERE id=$1',[oldId])).rows[0].n,0,'enabled retention must purge old ticket');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM website_support_tickets WHERE id=$1',[newId])).rows[0].n,1,'recent ticket retained');
  }finally{
    await stop();
    await admin.query('DELETE FROM website_support_tickets WHERE id IN ($1,$2)',[oldId,newId]).catch(()=>{});
    await admin.query('DELETE FROM billing_plans WHERE id=$1',[plan]).catch(()=>{});
    await admin.query('DROP OWNED BY stage_web_catalog_fixture').catch(()=>{});
    await admin.query('DROP ROLE stage_web_catalog_fixture').catch(()=>{});
    await admin.end();
  }
});
