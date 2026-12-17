# Erteleme Mezarlığı

Yarım bıraktığın projeleri, alışkanlıkları ve hedefleri komik bir mezar taşı yazısıyla "gömdüğün", başkalarının mum yakıp çiçek bıraktığı dinamik bir web uygulaması.

- Sunucu: Node.js (yalnızca `pg` bağımlılığı), JSON API
- Veritabanı: PostgreSQL (Render ücretsiz plan)
- Yayın: Render Blueprint (`render.yaml`) ile tek tıkla web servisi + veritabanı

## Yerel demo ve test

Node.js kurulu bir bilgisayarda bu klasörden `npm run demo` komutunu çalıştır ve http://127.0.0.1:4187/ adresini aç. Bu modda örnek altı kayıt oluşturulur. Veri bellekte tutulur, işlem kapanınca sıfırlanır ve DATABASE_URL kullanılmaz. Aynı portta açık bir demo varsa mevcut sekmeyi kullan.

`npm test` komutu ayrı bir geçici sunucuda form doğrulamasını, mum bakiyesini, plan sahipliğini, tekrarlanan gün kaydını, analizleri ve yerel varlıkları sınar.

## Yerelde çalıştırma
```
npm install
node server.js   # DATABASE_URL yoksa bellek içi depolama kullanır
```

## API
- `GET /api/graves?sort=new|mourned&cat=...`
- `POST /api/graves` `{title, cat, cause, epitaph, born, died, by}`
- `POST /api/graves/:id/candle|flower|metoo`
- `GET /api/stats` toplam iş, en az bir kez diriltilen farklı iş, mum ve çiçek sayılarını döndürür.
- `GET /api/analytics?days=7` seçili dönemde gömülen işleri ve bu işlerin diriltme planlarını inceler. 0 tüm kayıtları, 7 ve 30 bugünü de içeren son günleri seçer. Haftalık grafik her zaman son 7 günü Türkiye saatine göre gösterir.
- `POST /api/revivals/:id/day` için `{ "day": "YYYY-MM-DD", "mark": true }` bir günü ikinci kez kaydedince önceki işareti kaldırmaz. Odak sayacı yalnızca açık sayfada çalışır. Takvime kayıt kullanıcı onayıyla yapılır.
- `GET /api/revivals/:id/google?saat=20:00` → hazır Google Takvim etkinliğine yönlendirir (hedefe göre günler, 3 hafta)
- `GET /api/revivals/:id/takvim.ics?saat=20:00` → iPhone / Outlook için hatırlatmalı takvim dosyası
