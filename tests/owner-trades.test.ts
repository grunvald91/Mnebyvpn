import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOwnerTradeNotice,processOwnerTradeNotices,type TradeNotice,type TradeQueue} from '../packages/notifications/src/owner-trades.ts';
import type {telegramSupportSend} from '../packages/support/src/telegram-relay.ts';

const sample:TradeNotice={orderId:'00000000-0000-4000-8000-000000000001',kind:'ORDER',
  product:'vpn',provider:'telegram_stars',state:'PENDING',title:'VPN 15 дней',
  amount:60,currency:'XTR',durationSeconds:1296000,activated:false,attempt:1,eventAt:new Date('2026-12-29T06:00:00Z')};

test('owner notice identifies VPN, DNS and bundle, and actual currency/status',()=>{
  const text=formatOwnerTradeNotice(sample);
  assert.match(text,/Новый заказ/);assert.match(text,/ожидает оплаты/);
  assert.match(text,/60 ⭐/);assert.match(text,/15 дн/);
  const dns=formatOwnerTradeNotice({...sample,product:'smart_dns',kind:'PAID',
    provider:'yookassa',currency:'RUB',amount:24900,state:'PAID'});
  assert.match(dns,/Smart DNS/);assert.match(dns,/249 ₽/);assert.match(dns,/Оплата подтверждена/);
  const bundle=formatOwnerTradeNotice({...sample,kind:'TRIAL',product:'bundle',amount:0,
    provider:'internal_trial',state:'TRIAL',title:null,durationSeconds:null});
  assert.match(bundle,/Общий тариф/);assert.match(bundle,/бесплатно/);assert.match(bundle,/активация в процессе/);
  assert.match(formatOwnerTradeNotice({...sample,kind:'TRIAL',activated:true}),/активирован/);
});

test('owner delivery exclusively uses existing operator, retries outage without settling customer orders',async()=>{
  const jobs:TradeNotice[]=[sample,{...sample,kind:'PAID',state:'PAID'}];
  const final:Array<[TradeNotice,boolean,number]>=[];
  const queue:TradeQueue={discover:async()=>2,reserve:async()=>jobs.shift()??null,
    finalize:async(...args)=>{final.push(args);}};
  const config={botToken:'test-token',operatorId:123456};
  const calls:number[]=[];
  const send:typeof telegramSupportSend=async(_config,text,to)=>{
    assert.match(text,/MNEBYVPN/);calls.push(to!);
    if(calls.length===1)throw Error('temporary error');
  };
  assert.deepEqual(await processOwnerTradeNotices(queue,config,send),{discovered:2,sent:1,retried:1});
  assert.deepEqual(calls,[123456,123456]);
  assert.equal(final[0][1],false);assert.equal(final[0][2],30);
  assert.equal(final[1][1],true);assert.equal(final[1][2],0);
  assert.deepEqual(await processOwnerTradeNotices(queue,{...config,botToken:''},send),
    {discovered:0,sent:0,retried:0});
});
