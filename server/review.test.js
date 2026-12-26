import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAssessmentServer, readConfig } from './index.js';
import { assessSheets, prepareModelFacts, validateModelOutput } from './model-review.js';
import { collectRelatedCases, parseWorkbookSheets } from '../src/risk-engine.js';
import { redactAssessmentResults } from '../src/privacy.js';

const sheets = [
  { name: '事件记录', fileName: '模拟事件.xlsx', rows: [['个案编号', '姓名', '典型场景', '备注'], ['CASE-01', '模拟甲', '聚众斗殴，携带管制刀具', '模拟甲的联系手机号13800138000']] },
  { name: '照护记录', fileName: '模拟照护.xlsx', rows: [['个案编号', '照护情况'], ['CASE-01', '母亲外出，无人照护']] },
];
const validOutput = () => ({
  clues: [
    { code: 'I02', grade: 1, negative: false, uncertain: false, factId: 'F1', quote: '聚众斗殴' },
    { code: 'I09', grade: 1, negative: false, uncertain: false, factId: 'F1', quote: '携带管制刀具' },
    { code: 'V01', grade: 1, negative: false, uncertain: false, factId: 'F3', quote: '无人照护' },
  ],
  urgentClues: [], contextClues: [], protectiveClues: [], interactions: [],
  recommendations: [{ text: '开展冲突降级和安全照护支持', factIds: ['F1', 'F3'] }],
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test('重复启动时提示端口占用并正常退出', async () => {
  const occupied = createServer((request, response) => response.end('occupied'));
  const url = await listen(occupied);
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./index.js', import.meta.url))], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(occupied.address().port) },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [exitCode] = await once(child, 'close');
    assert.equal(exitCode, 1);
    assert.match(stderr, /已被占用/);
    assert.doesNotMatch(stderr, /Unhandled|node:events|at Server/);
    assert.equal(await (await fetch(url)).text(), 'occupied');
  } finally { await close(occupied); }
});

test('规则接口保持原有跨表关联和评分结果', async () => {
  const config = readConfig({});
  const actual = await assessSheets(sheets, {}, 'rules', config);
  assert.deepEqual(actual.cases, parseWorkbookSheets(sheets));
  assert.equal(actual.cases.length, 1);
  assert.equal(actual.cases[0].sourceCount, 2);
  assert.equal(actual.cases[0].recordCount, 2);
});

test('研判后统一脱敏身份字段、跨表摘要、线索、来源和模型建议，评分保持精度', () => {
  const privateSheets = [
    { name: '张三事件', fileName: '张三记录.xlsx', rows: [
      ['身份证号', '姓名', '监护人姓名', '手机号', '邮箱', '家庭住址', '学校', '班级', '出生日期', '微信号', '典型场景'],
      ['110101201201011234', '张三', '李四', '13800138000', 'demo@example.com', '示例市示例路123号', '示例中学', '七年级一班', '2012-01-01', 'wx_demo_123', '张三聚众斗殴，携带管制刀具。李四电话13800138000，居住于示例市示例路123号'],
    ] },
    { name: '照护记录', fileName: '张三照护.xlsx', rows: [['身份证号', '照护情况'], ['110101201201011234', '李四外出，张三无人照护']] },
  ];
  const originals = parseWorkbookSheets(privateSheets);
  originals[0].modelReview = { recommendations: [{ text: '联系李四13800138000，前往示例中学开展支持', sources: ['张三记录.xlsx'] }] };
  const snapshot = structuredClone(originals);
  const result = redactAssessmentResults(originals, ['张三记录.xlsx']);
  const serialized = JSON.stringify(result);
  for (const value of ['张三', '李四', '13800138000', '110101201201011234', 'demo@example.com', '示例市示例路123号', '示例中学', '七年级一班', '2012-01-01', 'wx_demo_123']) {
    assert.ok(!serialized.includes(value), `隐私字段仍出现 ${value}`);
  }
  assert.match(serialized, /张\*\*|李\*\*/);
  assert.match(serialized, /138\*\*\*\*8000/);
  assert.match(serialized, /聚众斗殴/);
  assert.match(serialized, /携带管制刀具/);
  assert.match(serialized, /无人照护/);
  assert.deepEqual(result.cases[0].v, originals[0].v);
  assert.deepEqual(result.cases[0].i, originals[0].i);
  assert.equal(result.cases[0].recordCount, 2);
  assert.deepEqual(originals, snapshot);
  assert.deepEqual(redactAssessmentResults(result.cases, result.sourceFiles), result);
});

test('自由文本中的常见号码和邮箱脱敏，敏感编号转换为唯一展示编号', () => {
  const originals = [
    { id: '110101201201011234', scenario: '手机号+86 139-0013-9000，旧证件110101990101123，座机010-12345678，邮箱demo@example.com。聚众斗殴' },
    { id: '110101201201015678', alias: '13800138000', scenario: '姓名：王五，家庭住址：示例路456号，学校：示例小学。无人照护' },
    { id: 'CASE-0001', scenario: '携带管制刀具' },
  ];
  const result = redactAssessmentResults(originals).cases;
  assert.equal(new Set(result.map(item => item.id)).size, 3);
  assert.equal(result[2].id, 'CASE-0001');
  assert.doesNotMatch(JSON.stringify(result), /110101201201011234|110101201201015678|139-0013-9000|110101990101123|010-12345678|demo@example.com|王五|示例路456号|示例小学/);
  assert.match(result[0].scenario, /139\*\*\*\*9000/);
  assert.match(result[0].scenario, /聚众斗殴/);
  assert.match(result[1].scenario, /无人照护/);
});

test('学校和班级的行为记录继续保留用于展示依据', () => {
  const originals = parseWorkbookSheets([{ name: '记录', fileName: '模拟.xlsx', rows: [
    ['编号', '姓名', '学校名称', '学校表现', '班级情况', '典型场景'],
    ['CASE-01', '张三', '示例中学', '张三反复遭受欺凌', '班级内多次被殴打', '张三在示例中学反复遭受欺凌'],
  ] }]);
  const result = redactAssessmentResults(originals).cases[0];
  assert.match(result.scenario, /反复遭受欺凌/);
  assert.equal(result.rawFacts.find(fact => fact.header === '学校表现').value, '张**反复遭受欺凌');
  assert.equal(result.rawFacts.find(fact => fact.header === '班级情况').value, '班级内多次被殴打');
  assert.doesNotMatch(JSON.stringify(result), /张三|示例中学/);
});

test('模型输入屏蔽直接身份字段和文本内姓名、手机号', () => {
  const facts = prepareModelFacts(collectRelatedCases(sheets)[0]);
  const sent = JSON.stringify(facts.map(({ id, header, value }) => ({ id, header, value })));
  assert.doesNotMatch(sent, /CASE-01|模拟甲|13800138000|模拟事件.xlsx/);
  assert.match(sent, /聚众斗殴/);
  assert.match(sent, /无人照护/);
});

test('模型原文引用与档位、要素、交互项接受严格校验', () => {
  const facts = prepareModelFacts(collectRelatedCases(sheets)[0]);
  assert.equal(validateModelOutput(validOutput(), facts).evidence.length, 3);
  const mutations = [
    value => { value.clues[0].quote = '原文没有的事件'; },
    value => { value.clues[0].factId = 'F999'; },
    value => { value.clues[0].code = '__proto__'; },
    value => { value.clues[0].grade = 4; },
    value => { value.clues[0].negative = true; },
    value => { value.interactions = [{ id: 'IE1', factIds: ['F1'] }]; },
    value => { value.recommendations[0].factIds = []; },
  ];
  for (const mutate of mutations) {
    const value = validOutput();
    mutate(value);
    assert.throws(() => validateModelOutput(value, facts), { code: 'INVALID_MODEL_OUTPUT' });
  }
});

test('HTTP 模型接口完成跨表双向线索提取及规则计分', async () => {
  let upstreamCalls = 0;
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(body.model, 'test-model');
    assert.doesNotMatch(body.messages[1].content, /模拟甲|13800138000|CASE-01/);
    upstreamCalls++;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(validOutput()) } }] }));
  });
  const upstreamUrl = await listen(upstream);
  const config = readConfig({ MODEL_API_BASE_URL: `${upstreamUrl}/v1`, MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model', ASSESSMENT_ACCESS_TOKEN: 'test-access' });
  const server = createAssessmentServer(config);
  const url = await listen(server);
  try {
    const response = await fetch(`${url}/api/assess`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access' },
      body: JSON.stringify({ sheets, mode: 'model' }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.meta.modelCompleted, 1);
    assert.equal(result.meta.rulesFallback, 0);
    assert.equal(upstreamCalls, 1);
    assert.deepEqual(result.cases[0].evidence.map(clue => clue.code), ['I02', 'I09', 'V01']);
    assert.ok(result.cases[0].i.score > 0);
    assert.ok(result.cases[0].v.score > 0);
    assert.match(result.cases[0].support, /冲突降级/);
    assert.match(result.cases[0].modelReview.recommendations[0].sources[0], /模拟事件.xlsx/);
    assert.doesNotMatch(JSON.stringify(result), /模拟甲|13800138000/);
  } finally {
    await close(server);
    await close(upstream);
  }
});

test('模型返回无依据的线索时采用完整规则结果并明示原因', async () => {
  const upstream = createServer((request, response) => {
    request.resume();
    const output = validOutput();
    output.clues[0].quote = '不存在的原文';
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
  });
  const url = await listen(upstream);
  try {
    const result = await assessSheets(sheets, {}, 'model', readConfig({ MODEL_API_BASE_URL: url, MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model' }));
    assert.equal(result.meta.rulesFallback, 1);
    assert.equal(result.cases[0].modelReview.errorCode, 'INVALID_MODEL_OUTPUT');
    assert.equal(result.cases[0].recordCount, 2);
    assert.deepEqual(result.cases[0].v, parseWorkbookSheets(sheets)[0].v);
  } finally { await close(upstream); }
});

test('超时可恢复为规则研判', async () => {
  const upstream = createServer(request => request.resume());
  const url = await listen(upstream);
  try {
    const config = { ...readConfig({ MODEL_API_BASE_URL: url, MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model' }), modelTimeoutMs: 50 };
    const result = await assessSheets(sheets, {}, 'model', config);
    assert.equal(result.meta.rulesFallback, 1);
    assert.equal(result.cases[0].modelReview.errorCode, 'MODEL_TIMEOUT');
  } finally { await close(upstream); }
});

test('模型纠正第三人行为后，原有文字匹配结果不会再抬高该对象等级', async () => {
  const input = [{ name: '记录', fileName: '模拟.xlsx', rows: [['编号', '事件'], ['CASE-02', '父亲殴打他人，该生在家正常生活']] }];
  const upstream = createServer((request, response) => {
    request.resume();
    const output = { clues: [], urgentClues: [], contextClues: [], protectiveClues: [], interactions: [], recommendations: [] };
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
  });
  const url = await listen(upstream);
  try {
    const config = readConfig({ MODEL_API_BASE_URL: url, MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model' });
    const result = await assessSheets(input, {}, 'model', config);
    assert.equal(result.meta.modelCompleted, 1);
    assert.equal(result.cases[0].priority, 1);
    assert.deepEqual(result.cases[0].contextEvidence, []);
    assert.deepEqual(result.cases[0].evidence, []);
  } finally { await close(upstream); }
});

test('单个对象失败时其余对象仍完成模型研判', async () => {
  const input = [{ name: '记录', fileName: '模拟.xlsx', rows: [['编号', '事件'], ['CASE-01', '聚众斗殴'], ['CASE-02', '携带管制刀具']] }];
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const value = JSON.parse(body.messages[1].content).facts[0].value;
    if (value === '携带管制刀具') {
      response.writeHead(401);
      response.end('{}');
      return;
    }
    const output = { ...validOutput(), clues: validOutput().clues.slice(0, 1), recommendations: [] };
    response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
  });
  const url = await listen(upstream);
  try {
    const result = await assessSheets(input, {}, 'model', readConfig({ MODEL_API_BASE_URL: url, MODEL_API_KEY: 'test-key', MODEL_NAME: 'test-model' }));
    assert.equal(result.meta.modelCompleted, 1);
    assert.equal(result.meta.rulesFallback, 1);
    assert.equal(result.cases[0].modelReview.status, 'completed');
    assert.equal(result.cases[1].modelReview.status, 'fallback');
    assert.ok(result.cases[1].evidence.some(clue => clue.code === 'I09'));
  } finally { await close(upstream); }
});

test('访问控制、输入校验及缺少模型配置返回明确错误', async () => {
  const server = createAssessmentServer(readConfig({ ASSESSMENT_ACCESS_TOKEN: 'test-access' }));
  const url = await listen(server);
  const post = (body, token = 'test-access') => fetch(`${url}/api/assess`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.modelConfigured, false);
    assert.equal(health.requiresToken, true);
    const directVisit = await fetch(`${url}/api/assess`);
    assert.equal(directVisit.status, 405);
    assert.equal(directVisit.headers.get('allow'), 'POST, OPTIONS');
    assert.match((await directVisit.json()).error, /POST.*前端页面导入表格/);
    assert.equal((await fetch(`${url}/api/missing`)).status, 404);
    assert.equal((await post({ sheets }, 'wrong')).status, 401);
    assert.equal((await post({ sheets: [] })).status, 400);
    assert.equal((await post({ sheets: [{ name: '空表', fileName: '空表.xlsx', rows: [['表头']] }] })).status, 400);
    const oversized = await post({ sheets: [], padding: 'x'.repeat(4 * 1024 * 1024) });
    assert.equal(oversized.status, 413);
    assert.equal((await post({ sheets, options: { alignByRow: 'false' } })).status, 400);
    assert.equal((await post({ sheets, mode: 'model' })).status, 503);
    const rules = await post({ sheets, mode: 'rules' });
    assert.equal(rules.status, 200);
    assert.doesNotMatch(await rules.text(), /模拟甲|13800138000/);
    const denied = await fetch(`${url}/api/health`, { headers: { Origin: 'https://untrusted.example' } });
    assert.equal(denied.status, 403);
  } finally { await close(server); }
});
