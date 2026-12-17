// Sadece bu bilgisayarda, geçici kayıtlarla çalıştır. Canlı veritabanına bağlanma.
const { randomUUID } = require('node:crypto');
const port = 4187;
const base = 'http://127.0.0.1:' + port;
const visitor = randomUUID();
async function request(url, body, vid = visitor) {
  const r = await fetch(base + '/api/' + url, {
    headers: { 'Content-Type':'application/json', 'X-Visitor':vid },
    ...(body ? { method:'POST',body:JSON.stringify(body) } : {})
  });
  if (!r.ok) throw Error(await r.text());
  return r.json();
}
async function seed() {
  const samples = [
    ['İspanyolca öğrenmek','Dil öğrenme','Plansız başladım','Hola dedim, gerisi gelmedi.','Her gün bir sesli mesaj dinle.'],
    ['İlk mobil uygulamam','Yan proje','Mükemmeliyetçilik','Logoyu on iki kez çizdim. Kod hâlâ bekliyor.','Önce tek düğmeli bir sürüm yap.'],
    ['Günde 20 sayfa okumak','Kitap','Telefon ve diziler','Ayraç aynı sayfada emekli oldu.','Telefonu dışarıda bırakıp iki sayfa oku.'],
    ['Gitarda ilk şarkım','Hobi','Motivasyon kaybı','Üç akor öğrendim. Komşular dördüncüyü istemedi.','Sevdiğim şarkının nakaratıyla başla.'],
    ['Final haftası çalışma planı','Ders','Hedef çok büyüktü','Renkli kalemlerle hazırlandı. Hiç açılmadı.','Tüm konuları sıralamak yerine bir soru çöz.'],
    ['Sabah altıda koşmak','Spor','Yarın başlarım','Alarm çaldı. Kimse kalkmadı.','Akşam yemeğinden sonra kısa bir yürüyüş dene.']
  ];
  const day = n=>new Date(Date.now()-n*86400000).toLocaleDateString('en-CA',{timeZone:'Europe/Istanbul'});
  for (const [i,[title,cat,cause,epitaph,lesson]] of samples.entries()) {
    const g = await request('graves',{title,cat,cause,epitaph,lesson,died:day(6-i),born:day(12+i*3),by:'Demo',kind:i===1?'failed':'abandoned'});
    if(i%2) await request('graves/'+g.id+'/revive',{step:lesson,goal:3});
    await request('graves/'+g.id+'/candle',{},randomUUID());
    if(i!==0) await request('graves/'+g.id+'/flower',{},randomUUID());
  }
  console.log('Örnek kayıtlar hazır. ' + base);
}
if(require.main===module){
  delete process.env.DATABASE_URL;
  process.env.PORT=String(port);
  process.env.HOST='127.0.0.1';
  require('./server').once('listening',()=>seed().catch(console.error));
}
module.exports=seed;
