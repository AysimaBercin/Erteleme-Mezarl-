const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
delete process.env.DATABASE_URL;
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
const server = require('../server');
let url;
before(async () => {
  if (!server.listening) await once(server,'listening');
  url = 'http://127.0.0.1:'+server.address().port;
});
after(()=>server.close());
const today = new Date().toLocaleDateString('en-CA',{timeZone:'Europe/Istanbul'});
const grave = {title:'Her gün yürümek',cat:'Spor',cause:'Yarın başlarım',died:today,lesson:'5 dakika ile başla.'};
async function api(path, body, status=200, visitor='demo-kisi-1') {
  const r = await fetch(url+'/api/'+path, {
    headers:{'Content-Type':'application/json','X-Visitor':visitor},
    ...(body ? {method:'POST',body:JSON.stringify(body)} : {})
  });
  const data = await r.json();
  assert.equal(r.status,status,JSON.stringify(data));
  return data;
}
test('Tarihleri ve boş kayıtları doğrular',async()=>{
  await api('graves',{...grave,born:'2025-02-30'},400);
  await api('graves',{...grave,title:' '},400);
  await api('graves',{...grave,died:'2099-12-30'},400);
  await api('analytics?days=42',null,400);
});
test('Gömme, mum, çiçek, diriltme, gün kaydı ve topluluk analizi',async()=>{
  const g=await api('graves',grave,201);
  assert.equal(g.me.candles,1);
  assert.equal((await api('mine',null,200,'demo-kisi-2')).graves.length,0);
  assert.equal((await api('graves'))[0].owner,undefined);
  assert.equal((await api('graves/'+g.id+'/candle',{})).me.candles,0);
  await api('graves/'+g.id+'/candle',{},402);
  assert.equal((await api('graves/'+g.id+'/flower',{})).flowers,1);
  const path='graves/'+g.id+'/revive';
  const body={step:'Bugün beş dakika yürü',goal:3};
  const plan=await api(path,body,201);
  assert.equal(plan.me.candles,3);
  await api(path,body,409);
  const dayPath='revivals/'+plan.id+'/day';
  await api(dayPath,{day:today},404,'demo-kisi-2');
  await api(dayPath,{day:'2026-02-31'},400);
  for(let i=0;i<2;i++) assert.deepEqual((await api(dayPath,{day:today,mark:true})).days,[today]);
  const stats=await api('stats');
  assert.equal(stats.revived,1);
  assert.equal(stats.candles,1);
  assert.equal(stats.flowers,1);
  for(const period of [0,7,30]){
    const a=await api('analytics?days='+period);
    assert.equal(a.total,1);assert.equal(a.week.length,7);assert.equal(a.week[6].n,1);
    assert.equal(a.revive.rate,100);
  }
  assert.deepEqual((await api(dayPath,{day:today})).days,[]);
});
test('Ana sayfanın görseli, yazı tipleri ve betikleri hazır',async()=>{
  const html=await (await fetch(url)).text();
  assert.doesNotThrow(()=>new Function(html.split('<script>')[1].split('</script>')[0]));
  const css=await (await fetch(url+'/assets/night.css')).text();
  for(const [,name] of css.matchAll(/url\(([^)]+)\)/g)){
    const res=await fetch(url+'/assets/'+name);
    assert.equal(res.status,200,name);
    await res.arrayBuffer();
  }
});
