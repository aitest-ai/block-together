# 一起拼積木

多人即時共編的 Scratch。官方 Scratch 編輯器（`@scratch/scratch-gui`）＋ Cloudflare Worker / Durable Object。

- `shared/core.js` 資料格式與合併規則（前後端共用）
- `src/worker.js` 房間、存檔、素材、舊版本
- `web/sync.js` Scratch VM ↔ 伺服器的同步
- `web/room.js` 編輯器畫面、游標、分享

```
npm install
npm run dev      # 本機 http://localhost:8787
npm test         # 合併規則測試
npm run deploy   # 發佈到 Cloudflare
```

Cloudflare 連 GitHub 自動部署時：Build command 填 `npm run build`，Deploy command 填 `npx wrangler deploy`。

不會同步的東西：程式執行中的變化（角色移動、變數的值）只在自己的畫面發生。

授權 AGPL-3.0。Scratch 名稱與角色是 Scratch 基金會的商標。
