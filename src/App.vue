<script setup>
import { computed, ref } from 'vue';
import seedCases from './seed-cases.json';
import { parseWorkbookSheets, readWorkbookSheets, readZipEntries, sheetTable } from './risk-engine.js';
import { requestModelAssessment } from './review-api.js';
import { redactAssessmentResults } from './privacy.js';

const levelNames = { 1: '常规关注', 2: '重点关注', 3: '高度关注', 4: '紧急关注' };
const levelShort = { 1: '一级', 2: '二级', 3: '三级', 4: '四级' };
const cases = ref(redactAssessmentResults(seedCases).cases);
const loadedFiles = ref(['内置仿真数据']);
const loadedSheetCount = ref(3);
const selectedId = ref('TC-25');
const searchText = ref('');
const direction = ref('all');
const priorityFilter = ref('all');
const matrixFilter = ref(null);
const fileInput = ref(null);
const pickerVisible = ref(false);
const pendingWorkbooks = ref([]);
const selectedSheetKeys = ref([]);
const alignByRow = ref(false);
const isReading = ref(false);
const importError = ref('');
const assessmentMode = ref('rules');
const accessToken = ref('');
const isAssessing = ref(false);
const assessmentNotice = ref('');
const batchMethod = ref('本地规则研判');
let assessmentController = null;

const emergencyCodes = (item) => [...new Set(String(item.emergency || '').match(/(?:HV|HI|C)\d{2}/g) || [])];
const isEmergency = (item) => item.confirmedEmergency ?? emergencyCodes(item).length > 0;
const priorityOf = (item) => item.priority || Math.max(item.v.level, item.i.level, item.reportedLevel || 0, isEmergency(item) ? 4 : 1);
const personLabel = (item) => item.name || item.id;
const sourceCountOf = (item) => item.sourceCount || (String(item.source || '').split(/\s*[+、，]\s*/).filter(Boolean).length);
const selectedCase = computed(() => cases.value.find((item) => item.id === selectedId.value) || cases.value[0]);
const selectedFindings = computed(() => selectedCase.value?.jointFindings?.length
  ? selectedCase.value.jointFindings
  : ['已根据当前记录完成受侵害与实施侵害双向评估，建议结合原始记录开展持续关爱回访。']);
const sourceCount = computed(() => new Set(cases.value.flatMap((item) => (item.rawFacts || []).map((fact) => fact.source.replace(/ · 第\d+行$/, '')))).size || loadedSheetCount.value);
const originalRecordCount = computed(() => cases.value.reduce((count, item) => count + (item.recordCount || 1), 0));
const linkedCount = computed(() => cases.value.filter((item) => sourceCountOf(item) > 1).length);
const bothDirectionCount = computed(() => cases.value.filter((item) => item.v.level >= 2 && item.i.level >= 2).length);
const urgentCount = computed(() => cases.value.filter(isEmergency).length);
const highCount = computed(() => cases.value.filter((item) => priorityOf(item) >= 3).length);
const summaryThemes = computed(() => {
  const counts = new Map();
  for (const item of cases.value) {
    for (const code of new Set((item.evidence || []).filter((clue) => !clue.negative).map((clue) => clue.code))) {
      counts.set(code, (counts.get(code) || 0) + 1);
    }
  }
  return [...counts].sort((left, right) => right[1] - left[1]).slice(0, 6);
});
const priorityPeople = computed(() => [...cases.value].filter((item) => priorityOf(item) >= 2).sort((left, right) => priorityOf(right) - priorityOf(left)).slice(0, 4));
const filteredCases = computed(() => {
  const query = searchText.value.trim().toLowerCase();
  return [...cases.value]
    .filter((item) => {
      const haystack = [item.id, item.alias, item.name, item.group, item.source, item.scenario, item.support, item.emergency].join(' ').toLowerCase();
      if (query && !haystack.includes(query)) return false;
      if (direction.value === 'V' && item.v.level < 1) return false;
      if (direction.value === 'I' && item.i.level < 1) return false;
      if (direction.value === 'both' && !(item.v.level >= 3 && item.i.level >= 3)) return false;
      if (priorityFilter.value === 'urgent' && !isEmergency(item)) return false;
      if (priorityFilter.value === 'high' && priorityOf(item) < 3) return false;
      if (priorityFilter.value === 'linked' && !(sourceCountOf(item) > 1)) return false;
      if (matrixFilter.value && (item.v.level !== matrixFilter.value.v || item.i.level !== matrixFilter.value.i)) return false;
      return true;
    })
    .sort((left, right) => priorityOf(right) - priorityOf(left) || Math.max(right.v.score, right.i.score) - Math.max(left.v.score, left.i.score));
});
const sheetChoices = computed(() => pendingWorkbooks.value.flatMap((workbook, workbookIndex) => workbook.sheets.map((sheet, sheetIndex) => {
  const key = `${workbookIndex}:${sheetIndex}`;
  const table = sheetTable(sheet, sheetIndex);
  const serialColumn = table.headers.findIndex((header) => /^(?:序号|行号|记录序号)$/.test(header.trim()));
  const hasContinuousSerial = serialColumn >= 0 && table.data.every(({ row }, index) => Number(row[serialColumn]) === index + 1);
  return { key, fileName: workbook.name, sheetName: sheet.name, rows: table.data.length, headers: table.headers.slice(0, 7).join(' · '), hasContinuousSerial };
})));
const selectedSheetChoices = computed(() => sheetChoices.value.filter((sheet) => selectedSheetKeys.value.includes(sheet.key)));
const rowAlignmentAvailable = computed(() => selectedSheetChoices.value.length > 1
  && new Set(selectedSheetChoices.value.map((sheet) => sheet.fileName)).size === selectedSheetChoices.value.length
  && selectedSheetChoices.value.every((sheet) => sheet.rows === selectedSheetChoices.value[0].rows));
const rowAlignmentSuggested = computed(() => rowAlignmentAvailable.value && selectedSheetChoices.value.some((sheet) => sheet.hasContinuousSerial));
const matrixLabels = [1, 2, 3, 4];
const levelCounts = computed(() => ['v', 'i'].map((key) => matrixLabels.map((level) => cases.value.filter((item) => item[key].level === level).length)));

function levelTagTheme(level) {
  if (level >= 4) return 'danger';
  if (level === 3) return 'warning';
  if (level === 2) return 'primary';
  return 'success';
}

function openFilePicker() {
  fileInput.value?.click();
}

async function handleFileChange(event) {
  const files = [...(event.target.files || [])];
  event.target.value = '';
  if (!files.length) return;
  isReading.value = true;
  importError.value = '';
  try {
    const workbooks = await Promise.all(files.map(async (file) => ({
      name: file.name,
      sheets: readWorkbookSheets(await readZipEntries(await file.arrayBuffer()), file.name),
    })));
    if (workbooks.every((workbook) => workbook.sheets.length === 0)) throw new Error('未找到可读取的工作表');
    pendingWorkbooks.value = workbooks;
    selectedSheetKeys.value = sheetChoices.value.map((sheet) => sheet.key);
    alignByRow.value = rowAlignmentSuggested.value;
    pickerVisible.value = true;
  } catch (error) {
    importError.value = `读取失败：${error.message || error}`;
  } finally {
    isReading.value = false;
  }
}

function closePicker() {
  assessmentController?.abort();
  pickerVisible.value = false;
}

async function importSelectedSheets() {
  if (isAssessing.value) return;
  const selected = new Set(selectedSheetKeys.value);
  const sheets = pendingWorkbooks.value.flatMap((workbook, workbookIndex) => workbook.sheets.filter((_, sheetIndex) => selected.has(`${workbookIndex}:${sheetIndex}`)));
  if (!sheets.length) return;
  const controller = new AbortController();
  assessmentController = controller;
  isAssessing.value = true;
  importError.value = '';
  try {
    const options = { alignByRow: alignByRow.value && rowAlignmentAvailable.value };
    let result;
    if (assessmentMode.value === 'model') {
      result = await requestModelAssessment(sheets, options, accessToken.value, controller.signal);
    } else {
      result = { cases: parseWorkbookSheets(sheets, options) };
    }
    controller.signal.throwIfAborted();
    const importedFiles = pendingWorkbooks.value.filter((_, workbookIndex) => pendingWorkbooks.value[workbookIndex].sheets.some((_, sheetIndex) => selected.has(`${workbookIndex}:${sheetIndex}`))).map((workbook) => workbook.name);
    const redacted = redactAssessmentResults(result.cases, importedFiles);
    cases.value = redacted.cases;
    assessmentNotice.value = result.meta?.rulesFallback
      ? `${result.meta.modelCompleted} 个对象完成模型辅助研判，${result.meta.rulesFallback} 个对象因模型调用或返回校验失败采用规则研判，具体原因可在对象详情查看。`
      : '';
    batchMethod.value = assessmentMode.value === 'model' ? `模型辅助研判 · ${result.meta.modelCompleted}/${result.meta.total} 个对象` : '本地规则研判';
    loadedFiles.value = redacted.sourceFiles;
    loadedSheetCount.value = sheets.length;
    matrixFilter.value = null;
    searchText.value = '';
    direction.value = 'all';
    priorityFilter.value = 'all';
    selectedId.value = [...cases.value].sort((left, right) => priorityOf(right) - priorityOf(left))[0]?.id || '';
    pickerVisible.value = false;
    pendingWorkbooks.value = [];
  } catch (error) {
    if (!controller.signal.aborted) importError.value = `研判失败：${error.message || error}`;
  } finally {
    isAssessing.value = false;
    assessmentController = null;
  }
}

function selectPerson(item) {
  selectedId.value = item.id;
}

function selectMatrixCell(v, i) {
  matrixFilter.value = matrixFilter.value?.v === v && matrixFilter.value?.i === i ? null : { v, i };
}

function scoreLabel(item, key) {
  return item[key].conclusion || `${levelShort[item[key].level] || '一级'} · ${levelNames[item[key].level] || '常规关注'}`;
}

function displayScore(value) {
  const score = Number(value);
  return (Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0).toFixed(2);
}

function displayEmergency(item) {
  return emergencyCodes(item).join('/') || '无';
}

function cleanText(value) {
  return String(value ?? '').replace(/待核/g, '').replace(/资料不足/g, '当前数据').replace(/信息不足/g, '当前数据').replace(/预防性关注/g, '关注');
}

function themeName(code) {
  const clue = cases.value.flatMap((item) => item.evidence || []).find((item) => item.code === code);
  return clue?.name || code;
}

function sourceDescription(item) {
  return (item.rawFacts || []).map((fact) => ({ label: cleanText(fact.header), value: cleanText(fact.value), source: fact.source }));
}
</script>

<template>
  <main class="page-shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">V / I</span><span>课题一 · 双向风险研判</span></div>
      <div class="top-actions">
        <t-tag theme="primary" variant="light">{{ cases.length }} 个对象已研判</t-tag>
        <input ref="fileInput" class="file-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple @change="handleFileChange" />
        <t-button theme="primary" :loading="isReading" :disabled="isAssessing" @click="openFilePicker">导入多个表格</t-button>
      </div>
    </header>

    <section class="hero">
      <div>
        <div class="eyebrow">CASE REVIEW · EARLY WARNING</div>
        <h1>双向风险可视化研判预警</h1>
        <p>联合多个工作簿中的人员、事件和行为内容，输出受侵害与实施侵害两方向结论及支持建议。</p>
      </div>
      <div class="hero-note"><b>全量内容参与</b><span>按导入数据直接研判，带有待核标记的内容也参与分级。</span></div>
    </section>

    <t-alert v-if="importError" theme="error" :message="importError" closable @close="importError = ''" />
    <t-alert v-if="assessmentNotice" theme="warning" :message="assessmentNotice" closable @close="assessmentNotice = ''" />

    <section class="kpi-grid">
      <t-card class="kpi-card" :bordered="false"><div class="kpi-label">完成联合研判</div><div class="kpi-value">{{ cases.length }}</div><div class="kpi-foot">{{ originalRecordCount }} 条原始记录</div></t-card>
      <t-card class="kpi-card kpi-red" :bordered="false"><div class="kpi-label">紧急预警</div><div class="kpi-value">{{ urgentCount }}</div><div class="kpi-foot">含内容紧急线索</div></t-card>
      <t-card class="kpi-card kpi-amber" :bordered="false"><div class="kpi-label">高度关注及以上</div><div class="kpi-value">{{ highCount }}</div><div class="kpi-foot">综合双向线索与原记录级别</div></t-card>
      <t-card class="kpi-card" :bordered="false"><div class="kpi-label">跨表关联对象</div><div class="kpi-value">{{ linkedCount }}</div><div class="kpi-foot">{{ loadedSheetCount }} 张来源表参与研判</div></t-card>
    </section>

    <t-card class="summary-card" :bordered="false">
      <div class="section-heading"><div><h2>本批数据联合研判</h2><p>{{ sourceCount }} 张来源表 · {{ originalRecordCount }} 条记录 · 全部对象均已形成双向结论</p></div><t-tag theme="success" variant="light">全量内容参与</t-tag></div>
      <div class="summary-layout">
        <div class="summary-overview">
          <p class="summary-line">已关联 {{ linkedCount }} 个跨表对象，{{ bothDirectionCount }} 个对象同时出现受侵害与实施侵害关注线索。</p>
          <div class="theme-row"><t-tag v-for="([code, count]) in summaryThemes" :key="code" class="theme-chip" theme="primary" variant="light">{{ themeName(code) }} · {{ count }} 人</t-tag><span v-if="!summaryThemes.length" class="muted">当前记录已按现有字段完成研判，并提供常规关爱建议。</span></div>
        </div>
        <div v-if="priorityPeople.length" class="priority-panel">
          <span class="priority-label">优先关注</span>
          <div class="priority-row"><t-button v-for="item in priorityPeople" :key="item.id" class="risk-button" :class="`level-${priorityOf(item)}`" size="small" variant="outline" @click="selectPerson(item)">{{ personLabel(item) }} · {{ item.priorityLabel || levelNames[priorityOf(item)] }}</t-button></div>
        </div>
      </div>
    </t-card>

    <section class="dashboard-grid">
      <div class="main-column">
        <t-card class="panel-card" :bordered="false">
          <div class="section-heading"><div><h2>双向风险分布</h2><p>点击编号查看研判，点击格子空白处筛选对象</p></div><t-tag theme="default" variant="light">{{ cases.length }} 案</t-tag></div>
          <div class="matrix" role="grid" aria-label="受侵害与实施侵害风险矩阵">
            <div class="matrix-corner">受侵害 ↓<br />实施侵害 →</div>
            <div v-for="level in matrixLabels" :key="`head-${level}`" class="matrix-label">{{ levelNames[level] }}</div>
            <template v-for="v in matrixLabels" :key="`row-${v}`">
              <div class="matrix-label row-label">{{ levelNames[v] }}</div>
              <div v-for="i in matrixLabels" :key="`${v}-${i}`" class="matrix-cell" role="gridcell" :class="[`level-${Math.max(v, i)}`, { active: matrixFilter?.v === v && matrixFilter?.i === i }]">
                <button type="button" class="matrix-filter" :aria-pressed="matrixFilter?.v === v && matrixFilter?.i === i" :aria-label="`${levelNames[v]}受侵害风险，${levelNames[i]}实施侵害风险，${cases.filter((item) => item.v.level === v && item.i.level === i).length}人`" @click="selectMatrixCell(v, i)"></button>
                <span class="matrix-count">{{ cases.filter((item) => item.v.level === v && item.i.level === i).length }}</span>
                <div class="matrix-people">
                  <button v-for="item in cases.filter((candidate) => candidate.v.level === v && candidate.i.level === i)" :key="item.id" type="button" class="risk-tag matrix-person" :class="`level-${isEmergency(item) ? 4 : Math.max(v, i)}`" :aria-label="`查看 ${personLabel(item)} ${item.id} 的风险研判`" :title="`查看 ${personLabel(item)} ${item.id} 的风险研判`" :aria-pressed="selectedId === item.id" @click="selectPerson(item)">{{ item.id.slice(-2) }}</button>
                </div>
              </div>
            </template>
          </div>
          <div class="matrix-legend" aria-label="风险等级颜色说明">
            <span v-for="level in matrixLabels" :key="`legend-${level}`"><i :class="`level-${level}`"></i>{{ levelNames[level] }}</span>
          </div>
        </t-card>

        <t-card class="panel-card" :bordered="false">
          <div class="section-heading"><div><h2>方向分级统计</h2><p>分别统计两个方向的关注级别</p></div></div>
          <div class="bar-list">
            <div v-for="(key, directionIndex) in ['v', 'i']" :key="key" class="bar-row">
              <strong>{{ directionIndex === 0 ? '受侵害' : '实施侵害' }}</strong>
              <div class="bar-track"><span v-for="level in matrixLabels" :key="level" class="bar-segment" :class="`level-${level}`" :style="{ width: `${cases.length ? levelCounts[directionIndex][level - 1] / cases.length * 100 : 0}%` }" :title="`${levelNames[level]} ${levelCounts[directionIndex][level - 1]} 人`"></span></div>
              <div class="bar-labels"><span v-for="level in matrixLabels" :key="level">{{ levelNames[level] }} {{ levelCounts[directionIndex][level - 1] }}</span></div>
            </div>
          </div>
        </t-card>

        <t-card class="panel-card queue-card" :bordered="false">
          <div class="section-heading"><div><h2>研判对象</h2><p>按综合预警级别排序</p></div><t-tag theme="default" variant="light">{{ filteredCases.length }} / {{ cases.length }}</t-tag></div>
          <div class="filters">
            <t-input v-model="searchText" clearable placeholder="搜索姓名、描述或来源" />
            <t-select v-model="direction" placeholder="研判方向"><t-option value="all" label="全部方向" /><t-option value="V" label="受侵害" /><t-option value="I" label="实施侵害" /><t-option value="both" label="双向高度关注" /></t-select>
            <t-select v-model="priorityFilter" placeholder="关注筛选"><t-option value="all" label="全部关注级别" /><t-option value="urgent" label="含紧急线索" /><t-option value="high" label="高度关注及以上" /><t-option value="linked" label="跨表关联对象" /></t-select>
          </div>
          <div class="case-table-wrap">
            <table class="case-table" aria-label="研判对象列表">
              <thead><tr><th>编号</th><th>对象与记录</th><th>双向关注</th><th>综合预警</th></tr></thead>
              <tbody>
                <tr v-for="row in filteredCases" :key="row.id" :class="{ selected: selectedId === row.id }" tabindex="0" @click="selectPerson(row)" @keydown.enter="selectPerson(row)" @keydown.space.prevent="selectPerson(row)">
                  <td><span class="row-id">{{ row.id }}</span></td>
                  <td><div class="subject-cell"><strong>{{ personLabel(row) }}</strong><span>{{ cleanText(row.scenario) }}</span><small>{{ sourceCountOf(row) > 1 ? `关联 ${sourceCountOf(row)} 张表` : row.source }}</small></div></td>
                  <td><div class="tag-pair"><t-tag class="risk-tag" :class="`level-${row.v.level}`" size="small" :theme="levelTagTheme(row.v.level)" variant="light">受侵害 {{ row.v.conclusion || levelNames[row.v.level] }}</t-tag><t-tag class="risk-tag" :class="`level-${row.i.level}`" size="small" :theme="levelTagTheme(row.i.level)" variant="light">实施侵害 {{ row.i.conclusion || levelNames[row.i.level] }}</t-tag></div></td>
                  <td><t-tag class="risk-tag" :class="`level-${priorityOf(row)}`" :theme="levelTagTheme(priorityOf(row))" variant="light">{{ row.priorityLabel || levelNames[priorityOf(row)] }}</t-tag></td>
                </tr>
                <tr v-if="!filteredCases.length"><td class="empty-cases" colspan="4">当前筛选条件下没有匹配对象</td></tr>
              </tbody>
            </table>
          </div>
        </t-card>
      </div>

      <aside class="detail-column">
        <t-card v-if="selectedCase" class="detail-card" :bordered="false">
          <div class="detail-banner" :class="`level-${priorityOf(selectedCase)}`"><div class="detail-id">{{ selectedCase.id }}<span v-if="selectedCase.alias"> · {{ selectedCase.alias }}</span></div><div class="detail-title">{{ personLabel(selectedCase) }}</div><div class="detail-meta">{{ [selectedCase.age ? `${selectedCase.age} 岁` : '', selectedCase.gender, selectedCase.group].filter(Boolean).join(' · ') || '按导入内容研判' }}</div><t-tag class="banner-tag risk-tag" :class="`level-${priorityOf(selectedCase)}`" :theme="levelTagTheme(priorityOf(selectedCase))" variant="light">{{ selectedCase.priorityLabel || levelNames[priorityOf(selectedCase)] }}</t-tag></div>
          <div class="detail-content">
            <p v-if="selectedCase.modelReview?.status === 'completed'" class="model-method">模型辅助研判 · {{ selectedCase.modelReview.model }} · 规则引擎计分</p>
            <t-alert v-if="selectedCase.modelReview?.status === 'fallback'" theme="warning" :message="selectedCase.modelReview.message" />
            <div class="score-grid">
              <section v-for="key in ['v', 'i']" :key="key" class="score-card" :class="key">
                <div class="score-caption">{{ key === 'v' ? '受侵害 V' : '实施侵害 I' }}</div><div class="score-heading">{{ scoreLabel(selectedCase, key) }}</div>
                <t-progress :percentage="Number(displayScore(selectedCase[key].score))" :label="`${displayScore(selectedCase[key].score)}%`" theme="line" />
                <div class="score-number">{{ displayScore(selectedCase[key].score) }} <small>/ 100</small></div>
                <div class="score-reason">{{ cleanText(selectedCase[key].reason || selectedCase[key].triggers.join(' · ') || '根据当前导入要素计算') }}</div>
              </section>
            </div>
            <t-alert v-if="isEmergency(selectedCase)" theme="error" :message="`当前数据触发紧急预警 ${displayEmergency(selectedCase)}，优先开展安全响应`" />
            <section class="detail-section"><h3>联合研判结论</h3><ul><li v-for="finding in selectedFindings" :key="finding">{{ cleanText(finding) }}</li></ul></section>
            <section class="detail-section"><h3>合并记录摘要</h3><p>{{ cleanText(selectedCase.scenario) }}</p></section>
            <section v-if="selectedCase.evidence?.length" class="detail-section"><h3>识别线索</h3><div class="evidence-list"><article v-for="(clue, index) in selectedCase.evidence" :key="`${clue.code}-${index}`" class="evidence-item"><div><strong>{{ clue.code }} · {{ clue.name }}</strong><t-tag size="small" :theme="clue.negative ? 'default' : 'warning'" variant="light">{{ clue.negative ? '否定记录' : '风险线索' }}</t-tag></div><p>{{ cleanText(clue.header) }} · {{ cleanText(clue.text) }}</p><small>{{ clue.source }}</small></article></div></section>
            <section v-if="selectedCase.urgentEvidence?.length" class="detail-section"><h3>紧急线索</h3><div class="evidence-list"><article v-for="(clue, index) in selectedCase.urgentEvidence" :key="`${clue.code}-${index}`" class="evidence-item urgent-evidence"><strong>{{ clue.code }} · {{ cleanText(clue.text) }}</strong><small>{{ clue.source }}</small></article></div></section>
            <section class="detail-section support-section"><h3>行动与支持建议</h3><p>{{ cleanText(selectedCase.support) }}</p></section>
            <section v-if="selectedCase.modelReview?.recommendations?.length" class="detail-section"><h3>模型建议依据</h3><div class="evidence-list"><article v-for="(recommendation, index) in selectedCase.modelReview.recommendations" :key="index" class="evidence-item"><p>{{ recommendation.text }}</p><small>{{ recommendation.sources.join('；') }}</small></article></div></section>
            <t-collapse><t-collapse-panel value="evidence" header="查看合并来源字段"><div class="raw-facts"><div v-for="(fact, index) in sourceDescription(selectedCase)" :key="`${fact.source}-${index}`" class="raw-fact"><strong>{{ fact.label }}</strong><span>{{ fact.value }}</span><small>{{ fact.source }}</small></div></div></t-collapse-panel></t-collapse>
          </div>
        </t-card>
      </aside>
    </section>

    <footer class="page-footer"><span>数据来源 {{ loadedFiles.join('、') }}</span><span>结果已脱敏 · {{ batchMethod }} · {{ loadedSheetCount }} 张工作表参与</span></footer>

    <div v-if="pickerVisible" class="picker-overlay" role="presentation" @click.self="closePicker" @keydown.esc="closePicker">
      <section class="picker-dialog" role="dialog" aria-modal="true" aria-labelledby="picker-title" tabindex="-1" autofocus>
        <header class="picker-header">
          <h2 id="picker-title">选择要联合研判的文件与工作表</h2>
          <button class="picker-close" type="button" aria-label="关闭" @click="closePicker">×</button>
        </header>
        <div class="picker-body">
          <p class="dialog-intro">一次选择的多个 Excel 文件会一起分析。系统按共同编号、证件号码或姓名关联记录，未关联的记录也会纳入研判。</p>
          <div class="assessment-options">
            <t-radio-group v-model="assessmentMode" :disabled="isAssessing"><t-radio value="rules">本地规则研判</t-radio><t-radio value="model">模型辅助研判</t-radio></t-radio-group>
            <template v-if="assessmentMode === 'model'">
              <p>后端按对象汇总跨表记录，调用配置的模型提取线索并计算双向分级。模型调用前会屏蔽直接身份字段，事件文本仍会发送至所配置的模型服务。</p>
              <t-input v-model="accessToken" type="password" :disabled="isAssessing" placeholder="后端访问口令（后端配置后填写）" autocomplete="off" />
              <p v-if="isAssessing" role="status">正在进行模型联合研判，可取消后调整导入范围。</p>
            </template>
          </div>
          <div class="dialog-toolbar"><t-button size="small" variant="outline" :disabled="isAssessing" @click="selectedSheetKeys = sheetChoices.map((sheet) => sheet.key)">全选工作表</t-button><t-button size="small" variant="outline" :disabled="isAssessing" @click="selectedSheetKeys = []">清空选择</t-button><span>已选 {{ selectedSheetChoices.length }} 个工作表 · {{ new Set(selectedSheetChoices.map((sheet) => sheet.fileName)).size }} 个文件</span></div>
          <div class="row-link-option" :class="{ available: rowAlignmentAvailable }">
            <t-checkbox v-model="alignByRow" :disabled="!rowAlignmentAvailable || isAssessing">按行顺序关联同一对象</t-checkbox>
            <p v-if="rowAlignmentSuggested">检测到连续序号，且所选表的数据行数一致，已自动启用行对应关联。</p>
            <p v-else-if="rowAlignmentAvailable">仅当所选表记录顺序一致时启用。勾选后相同行号会合并为一个对象。</p>
            <p v-else>选择至少两个文件中记录数相同的工作表后，可按行顺序关联。字段匹配仍会自动执行。</p>
          </div>
          <t-checkbox-group v-model="selectedSheetKeys" class="sheet-groups" :disabled="isAssessing">
            <div v-for="(workbook, workbookIndex) in pendingWorkbooks" :key="workbook.name" class="sheet-file">
              <h3>{{ workbook.name }}<small>{{ workbook.sheets.length }} 张工作表</small></h3>
              <label v-for="(sheet, sheetIndex) in workbook.sheets" :key="`${workbookIndex}:${sheetIndex}`" class="sheet-row">
                <t-checkbox :value="`${workbookIndex}:${sheetIndex}`" />
                <span><strong>{{ sheet.name }}</strong><small>{{ sheetChoices.find((choice) => choice.key === `${workbookIndex}:${sheetIndex}`)?.rows || 0 }} 条记录 · {{ sheetChoices.find((choice) => choice.key === `${workbookIndex}:${sheetIndex}`)?.headers }}</small></span>
              </label>
            </div>
          </t-checkbox-group>
          <t-alert v-if="importError" theme="error" :message="importError" />
        </div>
        <footer class="picker-footer">
          <t-button variant="outline" @click="closePicker">{{ isAssessing ? '取消研判' : '取消' }}</t-button>
          <t-button theme="primary" :loading="isAssessing" :disabled="!selectedSheetKeys.length" @click="importSelectedSheets">{{ isAssessing ? '联合研判中' : '合并并联合研判' }}</t-button>
        </footer>
      </section>
    </div>
  </main>
</template>
