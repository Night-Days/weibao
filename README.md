# 双向风险可视化研判预警

Vue 3 + TDesign Vue Next implementation of the multi-workbook assessment demo.

导入按钮支持一次选择多个 `.xlsx` 文件。工作表选择页会合并展示各文件的工作表，系统优先按共同编号、证件号码或姓名关联记录。对于记录数一致且检测到连续序号的多文件数据，会自动启用“按行顺序关联同一对象”，适合“精简场景表 + 特定对象列表”这类没有共同 ID 的配套表格。未关联的记录也会独立参与研判。

## Run locally

```powershell
npm install
npm run dev
```

Open the local address printed by Vite. To create a production build, run `npm run build`. The generated application is in `dist/`.

## Project layout

- `src/App.vue` contains the dashboard, multi-workbook picker, filters, matrix, queue, and person detail.
- `src/risk-engine.js` contains the XLSX reader and existing content assessment logic.
- `src/seed-cases.json` contains the embedded 30-case demonstration dataset.
