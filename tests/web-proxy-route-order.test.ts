import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {makeOwnerProxyLinks} from '../packages/web/src/telegram-proxy-bonus.ts';

class Element {
  children:Element[]=[];
  tag:string;className:string;textContent:string;href='';type='';referrerPolicy='';target='';rel='';
  constructor(tag:string,cls='',text=''){this.tag=tag;this.className=cls;this.textContent=text;}
  append(...n:Element[]){this.children.push(...n);}
  querySelector(cls:string){return this.children.find(c=>'.'+c.className===cls)||null;}
  remove(){}
  addEventListener(){}
}
const src=readFileSync(new URL('../apps/web/public/app.js',import.meta.url),'utf8');
const start=src.indexOf('function renderProxyBonusBox('),end=src.indexOf('async function ensureProxyCredentials(',start);
assert.ok(start>=0&&end>start);
const render=runInNewContext(src.slice(start,end)+'\nrenderProxyBonusBox;',{
  node:(tag:string,cls='',text='')=>new Element(tag,cls,text),URL,
}) as (item:Element,data:unknown)=>void;
const secret='0123456789abcdef0123456789abcdef';
const direct={route:'direct' as const,host:'89.125.90.101',port:9446};
const russian={route:'ru' as const,host:'tg-ru.servgo.ru',port:443};
const rows=(container:Element)=>container.children[0]?.children.filter(c=>c.className==='dns-proxy-bonus-route')||[];

test('portal orders Russian primary before direct fallback even with reversed input',()=>{
  const links=makeOwnerProxyLinks(secret,'xapi.ozon.ru',[direct,russian]);
  const item=new Element('div');
  render(item,{links:[...links].reverse()});
  const actual=rows(item);
  assert.equal(actual.length,2);
  assert.match(actual[0].children[0].textContent,/российский сервер \(основной\)/);
  assert.equal(actual[0].children[1].textContent,'tg-ru.servgo.ru:443');
  assert.equal(actual[0].children[2].href,links[0].url);
  assert.match(actual[1].children[0].textContent,/зарубежный сервер \(резервный\)/);
  assert.equal(actual[1].children[2].href,links[1].url);
});
test('portal direct-only compatibility and refuses mismatched displayed URL',()=>{
  const one=makeOwnerProxyLinks(secret,'xapi.ozon.ru',[direct]);
  const item=new Element('div');render(item,{links:one});
  assert.equal(rows(item).length,1);
  assert.equal(rows(item)[0].children[0].textContent,'Напрямую через зарубежный сервер');
  const bad=new Element('div');render(bad,{links:[{...one[0],host:'tg-ru.servgo.ru'}]});
  assert.equal(rows(bad).length,0);
});
