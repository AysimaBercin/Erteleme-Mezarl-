# Erteleme Mezarlığı

Yarım bıraktığın projeleri, alışkanlıkları ve hedefleri komik bir mezar taşı yazısıyla "gömdüğün", başkalarının mum yakıp çiçek bıraktığı dinamik bir web uygulaması.

- Sunucu: Node.js (yalnızca `pg` bağımlılığı), JSON API
- Veritabanı: PostgreSQL (Render ücretsiz plan)
- Yayın: Render Blueprint (`render.yaml`) ile tek tıkla web servisi + veritabanı

## Yerelde çalıştırma
```
npm install
node server.js   # DATABASE_URL yoksa bellek içi depolama kullanır
```

## API
- `GET /api/graves?sort=new|mourned&cat=...`
- `POST /api/graves` `{title, cat, cause, epitaph, born, died, by}`
- `POST /api/graves/:id/candle|flower|metoo`
- `GET /api/stats`
- `GET /api/revivals/:id/google?saat=20:00` → hazır Google Takvim etkinliğine yönlendirir (hedefe göre günler, 3 hafta)
- `GET /api/revivals/:id/takvim.ics?saat=20:00` → iPhone / Outlook için hatırlatmalı takvim dosyası
