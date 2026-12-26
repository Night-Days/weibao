import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assessSheets } from './model-review.js';
import { redactAssessmentResults } from '../src/privacy.js';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function readConfig(env = process.env) {
  const integer = (key, fallback, min, max) => {
    const value = Number(env[key] || fallback);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} 必须为 ${min} 至 ${max} 的整数`);
    return value;
  };
  const modelBaseUrl = env.MODEL_API_BASE_URL || 'https://api.deepseek.com';
  const url = new URL(modelBaseUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('MODEL_API_BASE_URL 应为模型服务的 HTTP(S) 基础地址');
  }
  return {
    host: env.HOST || '127.0.0.1', port: integer('PORT', 3001, 1, 65535),
    modelBaseUrl, modelApiKey: env.MODEL_API_KEY || '', modelName: env.MODEL_NAME || '',
    jsonMode: env.MODEL_JSON_MODE !== 'false',
    modelTimeoutMs: integer('MODEL_TIMEOUT_MS', 60000, 1000, 180000),
    modelConcurrency: integer('MODEL_CONCURRENCY', 3, 1, 5),
    accessToken: env.ASSESSMENT_ACCESS_TOKEN || '',
    allowedOrigins: (env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(value => value.trim()).filter(Boolean),
  };
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) throw new HttpError(415, '请使用 application/json 提交数据');
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let oversized = false;
    request.on('data', chunk => {
      if (oversized) return;
      size += chunk.length;
      if (size > 4 * 1024 * 1024) {
        oversized = true;
        chunks.length = 0;
        reject(new HttpError(413, '请求超过 4 MB，请分批导入'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (oversized) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, '请求正文不是有效 JSON')); }
    });
    request.on('error', reject);
    request.on('aborted', () => reject(new HttpError(400, '数据传输已中断')));
  });
}

function validateRequest(body) {
  if (!body || !Array.isArray(body.sheets) || !body.sheets.length || body.sheets.length > 100) throw new HttpError(400, '请提交 1 至 100 张工作表');
  const mode = body.mode || 'rules';
  if (!['rules', 'model'].includes(mode)) throw new HttpError(400, 'mode 应为 rules 或 model');
  if (body.options !== undefined && (!body.options || typeof body.options !== 'object' || Array.isArray(body.options))) throw new HttpError(400, 'options 应为对象');
  if (body.options?.alignByRow !== undefined && typeof body.options.alignByRow !== 'boolean') throw new HttpError(400, 'alignByRow 应为布尔值');
  let cells = 0;
  let rows = 0;
  const sheets = body.sheets.map(sheet => {
    if (!sheet || typeof sheet.name !== 'string' || typeof sheet.fileName !== 'string' || !Array.isArray(sheet.rows)) throw new HttpError(400, '每张表需要 name、fileName 和 rows');
    for (const row of sheet.rows) {
      if (!Array.isArray(row) || row.length > 300) throw new HttpError(400, '每行应为最多 300 列的数组');
      rows++;
      cells += row.length;
      for (const value of row) {
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) throw new HttpError(400, '单元格应为文字、数字、布尔值或空值');
      }
    }
    return { name: sheet.name, fileName: sheet.fileName, rows: sheet.rows };
  });
  if (rows > 10000 || cells > 100000) throw new HttpError(413, '单批最多 10000 行、100000 个单元格，请分批导入');
  return { sheets, mode, options: { alignByRow: body.options?.alignByRow === true } };
}

function authorized(request, token) {
  if (!token) return true;
  const actual = Buffer.from(request.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createAssessmentServer(config) {
  let activeRequests = 0;
  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) {
      sendJson(response, 403, { error: '该页面来源未获允许，请检查 ALLOWED_ORIGINS 配置' });
      return;
    }
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' });
      response.end();
      return;
    }
    const path = request.url.split('?')[0];
    if (path === '/api/health' && request.method === 'GET') {
      sendJson(response, 200, { status: 'ok', modelConfigured: Boolean(config.modelApiKey && config.modelName), requiresToken: Boolean(config.accessToken) });
      return;
    }
    if (path !== '/api/assess') {
      sendJson(response, 404, { error: '接口不存在' });
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      sendJson(response, 405, {
        error: '研判接口需要使用 POST 请求并提交表格数据，请在前端页面导入表格后发起研判',
        method: 'POST', endpoint: '/api/assess', healthEndpoint: '/api/health',
      });
      return;
    }
    if (!authorized(request, config.accessToken)) {
      sendJson(response, 401, { error: '访问口令不正确或尚未填写' });
      return;
    }
    if (activeRequests >= 2) {
      sendJson(response, 429, { error: '后端正在处理其他批次，请稍后重试' });
      return;
    }
    activeRequests++;
    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    try {
      const { sheets, mode, options } = validateRequest(await readJson(request));
      if (mode === 'model' && (!config.modelApiKey || !config.modelName)) throw new HttpError(503, '后端尚未配置 MODEL_API_KEY 和 MODEL_NAME');
      const deadline = AbortSignal.timeout(540000);
      const result = await assessSheets(sheets, options, mode, config, AbortSignal.any([controller.signal, deadline]));
      if (!response.destroyed) sendJson(response, 200, { ...result, cases: redactAssessmentResults(result.cases).cases });
    } catch (error) {
      if (response.destroyed) return;
      const noRecords = error.message === '所选表格没有数据行，请选择含有记录的工作表';
      const status = error.status || (noRecords ? 400 : error.name === 'TimeoutError' ? 504 : 500);
      const message = error.status || noRecords ? error.message : error.name === 'TimeoutError' ? '该批次处理超时，请减少单批对象数后重试' : '研判处理失败，请检查工作表内容及后端配置';
      sendJson(response, status, { error: message });
    } finally {
      activeRequests--;
    }
  });
  server.requestTimeout = 30000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = readConfig();
  const server = createAssessmentServer(config);
  server.once('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`后端启动失败，${config.host}:${config.port} 已被占用。请先在已运行的后端终端按 Ctrl+C，再执行 npm run server。`);
    } else {
      console.error(`后端启动失败，${error.message}`);
    }
    process.exitCode = 1;
  });
  server.listen(config.port, config.host, () => {
    console.log(`研判后端已启动 http://${config.host}:${config.port}`);
    console.log(`模型配置${config.modelApiKey && config.modelName ? '完成' : '待填写，当前可使用规则接口'}`);
  });
}
