import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {PgOwnerTradeQueue,processOwnerTradeNotices} from '../../packages/notifications/src/owner-trades.ts';
import type {telegramSupportSend} from '../../packages/support/src/telegram-relay.ts';

test('canonical SQL outbox: one owner message per event, actual retry and later payment',async()=>{
  const pool=new Pool({host:process.env.PGHOST??'localhost',port:Number(process.env.PGPORT??5432),
    user:process.env.PGUSER??'test',password:process.env.PGPASSWORD??'test',
    database:process.env.PGDATABASE??'mnebyvpn_test',max:1});
  const client=await pool.connect();
  const account=randomUUID(),order=randomUUID(),trial=randomUUID();
  const queue=new PgOwnerTradeQueue(client);
  const config={botToken:'test-only',operatorId:123456};
  const messages:string[]=[];
  let fail=true;
  const send:typeof telegramSupportSend=async(_config,text,recipient)=>{
    assert.equal(recipient,123456);
    if(fail&&text.includes(order)){fail=false;throw Error('offline');}
    messages.push(text);
  };
  try{
    await client.query('BEGIN');
    // Isolate from every other disposable integration test. No production DB.
    await client.query("UPDATE public.owner_trade_notice_cutover SET since=clock_timestamp()");
    await client.query('INSERT INTO accounts(id,email_address) VALUES($1,$2)',[account,'notice-'+account+'@example.test']);
    await client.query(`INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,created_at)
      VALUES($1,$2,'vpn','yookassa',14900,'RUB',clock_timestamp())`,[order,account]);
    await client.query(`INSERT INTO order_terms(order_id,plan_id,plan_title,duration_seconds,
      dns_quota_bytes,dns_quota_queries_per_30d,device_limit,expires_at)
      SELECT $1,id,title,duration_seconds,dns_quota_bytes,dns_quota_queries_per_30d,device_limit,
        clock_timestamp()+interval '1 hour' FROM billing_plans WHERE id='vpn_30d_1device'`,[order]);
    await client.query(`INSERT INTO orders(id,account_id,product,provider,amount_minor,currency,state,created_at)
      VALUES($1,$2,'bundle','internal_trial',0,'XTR','TRIAL',clock_timestamp())`,[trial,account]);
    await client.query("INSERT INTO trial_grants(account_id,order_id,product) VALUES($1,$2,'bundle')",[account,trial]);
    assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:2,sent:1,retried:1});
    assert.equal(messages.length,1);assert.match(messages[0],/пробный доступ/i);
    assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:0,sent:0,retried:0});
    // Real capture is represented only in disposable SQL; no provider call.
    await client.query("UPDATE orders SET state='PAID' WHERE id=$1",[order]);
    await client.query("INSERT INTO provider_captures(provider,transaction_id,order_id,created_at) VALUES('yookassa',$1::uuid::text,$1::uuid,clock_timestamp())",[order]);
    assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:1,sent:0,retried:0});
    await client.query("UPDATE public.owner_trade_notices SET next_attempt_at=clock_timestamp() WHERE order_id=$1",[order]);
    assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:0,sent:2,retried:0});
    assert.equal(messages.length,3);assert.match(messages[1],/Новый заказ/);assert.match(messages[2],/Оплата подтверждена/);
    const rows=await client.query("SELECT kind,status,attempts FROM public.owner_trade_notices WHERE order_id=$1 ORDER BY kind",[order]);
    assert.deepEqual(rows.rows,[{kind:'ORDER',status:'SENT',attempts:2},{kind:'PAID',status:'SENT',attempts:1}]);
    assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:0,sent:0,retried:0});
  }finally{await client.query('ROLLBACK');client.release();await pool.end();}
});
