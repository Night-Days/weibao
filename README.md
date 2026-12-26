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

## 模型研判后端

后端使用 Node.js 原生 HTTP 和 fetch，运行环境为 Node.js 22.9 及以上。模型服务需兼容 OpenAI Chat Completions 接口。模型负责提取带原文引用的风险线索和支持建议，现有评分引擎负责计算双向分数、交互加分和等级。

### 本地启动

在项目目录复制配置文件。

```powershell
Copy-Item .env.example .env
```

在 `.env` 填写模型配置，模型名称从服务商控制台获取。基础地址填写到 `/chat/completions` 之前，例如 DeepSeek 使用 `https://api.deepseek.com`。其他服务可以按其要求配置带 `/v1` 的基础地址。

```dotenv
MODEL_API_BASE_URL=https://api.deepseek.com
MODEL_API_KEY=填写服务商密钥
MODEL_NAME=填写可用模型名称
```

分别在两个终端启动后端和前端。

```powershell
npm run server
```

```powershell
npm run dev
```

后端默认监听 `http://127.0.0.1:3001`，Vite 将 `/api` 请求代理至后端。修改 `.env` 后重启对应服务。在页面导入多个文件并选择工作表后，选择“模型辅助研判”，再点击“合并并联合研判”。本地规则模式也可以独立使用。

### 数据处理

1. 浏览器解析 Excel，将所选工作表的名称、文件名和二维行数据提交后端。
2. 后端复用已有对象关联逻辑，汇总同一对象的跨表记录。
3. 调用模型前屏蔽姓名、证件、编号、电话、详细地址和学校班级等直接身份字段，并替换事件文本内的已知姓名、身份证号和手机号。模型接收字段引用编号及文本，来源文件名保留在后端。
4. 每个对象独立调用模型，默认并发为 3。校验要素编码、档位、原文逐字引用、建议引用和交互项的要素依据。
5. 校验通过的模型线索参与现有规则计算，原表明确提供的档位和交互状态继续参与计算。模型提取结果可修正文字匹配产生的角色、否定语义等误识别。
6. 单个对象调用失败或返回不合格时，采用该对象完整数据的规则结果，并在批次提示和对象详情中说明原因。批次连接失败时导入窗口显示错误，可以调整后重试。

身份字段屏蔽属于基础处理，事件文本仍可能包含可识别个人的信息。真实数据接入外部模型前，需要结合实际字段和数据使用授权确认处理范围。表格中的文字按数据处理，提示词明确约束模型忽略其中的指令。原文引用校验检查引用存在性，角色判断、交互关系和建议适切性仍需人工复核。

### 接口

`GET /api/health` 返回服务状态、模型是否已配置以及是否需要访问口令。

`POST /api/assess` 接收以下 JSON。`mode` 可选 `rules`、`model`，默认为 `rules`。不同文件的多个工作表放入同一个 `sheets` 数组即可。

```json
{
  "mode": "model",
  "options": { "alignByRow": false },
  "sheets": [
    {
      "fileName": "模拟事件.xlsx",
      "name": "事件记录",
      "rows": [
        ["个案编号", "典型场景"],
        ["CASE-01", "聚众斗殴，携带管制刀具"]
      ]
    }
  ]
}
```

响应包含 `cases` 和 `meta`。`cases` 沿用前端已有对象结构，增加 `modelReview`，记录模型名称、提示词版本、模型建议来源及规则模式的等级供对照。`meta` 包含总对象数、模型完成数和规则回退数。

单批上限为 4 MB、100 张工作表、10000 行、100000 个单元格。每个对象最多向模型提交 300 个非身份字段和 50000 个字符，超出时该对象采用完整数据的规则研判。单次模型请求默认超时 60 秒，限流和服务端错误会在该超时内重试一次，整批最长处理 9 分钟。大批量数据可分批导入。

### 与 GitHub Pages 配合部署

后端需要部署到支持常驻 Node.js 服务的服务器或托管平台，配置 HTTPS 接口。将 `HOST` 设置为托管平台要求的监听地址，例如 `0.0.0.0`，并按平台设置 `PORT`。

对外开放时配置 `ASSESSMENT_ACCESS_TOKEN` 作为访问口令，在页面导入窗口填写。该口令只保存在当前页面内存。设置 `ALLOWED_ORIGINS` 允许前端来源，例如 `https://night-days.github.io`。此口令适合受控演示，面向多用户时还需接入用户登录及独立配额。

在前端构建环境设置 `VITE_ASSESSMENT_API_URL` 为后端 HTTPS 基础地址，然后重新构建发布。当前 GitHub Actions 工作流可以在构建步骤设置同名环境变量，或者本地构建时设置。模型密钥和后端访问口令只配置在后端，`.env` 已加入 Git 忽略。

### 验证

```powershell
npm run test:server
npm run build
```

后端测试使用本机模拟模型服务，覆盖跨表关联、双向输出、原文引用校验、身份字段屏蔽、超时回退、鉴权和请求校验。实际模型识别质量需配置密钥后，通过人工标注的仿真案例评估。
