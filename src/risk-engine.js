const levelShort={0:'一级',1:'一级',2:'二级',3:'三级',4:'四级'};
const zipU16=(view,offset)=>view.getUint16(offset,true);
const zipU32=(view,offset)=>view.getUint32(offset,true);
async function readZipEntries(buffer){
 const bytes=new Uint8Array(buffer),view=new DataView(buffer);let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65558);i--){if(zipU32(view,i)===0x06054b50){end=i;break}}
 if(end<0)throw new Error('文件不是有效的 XLSX ZIP 工作簿');
 const count=zipU16(view,end+10),directory=zipU32(view,end+16),decoder=new TextDecoder(),entries=new Map();let cursor=directory;
 for(let i=0;i<count;i++){
  if(zipU32(view,cursor)!==0x02014b50)throw new Error('工作簿 ZIP 目录无法读取');
  const method=zipU16(view,cursor+10),compressed=zipU32(view,cursor+20),nameLength=zipU16(view,cursor+28),extraLength=zipU16(view,cursor+30),commentLength=zipU16(view,cursor+32),local=zipU32(view,cursor+42),name=decoder.decode(bytes.slice(cursor+46,cursor+46+nameLength));
  const localName=zipU16(view,local+26),localExtra=zipU16(view,local+28),start=local+30+localName+localExtra,packed=bytes.slice(start,start+compressed);let content;
  if(method===0)content=packed;else if(method===8){if(!('DecompressionStream'in window))throw new Error('当前浏览器不支持本地 XLSX 解压，请使用新版 Chrome 或 Edge');content=new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())}else throw new Error(`暂不支持 ZIP 压缩方式 ${method}`);
  entries.set(name,decoder.decode(content));cursor+=46+nameLength+extraLength+commentLength;
 }
 return entries;
}
function worksheetRows(xml, sharedStrings = []) {
 const doc = new DOMParser().parseFromString(xml,'application/xml');
 if (doc.querySelector('parsererror')) throw new Error('工作表 XML 格式错误');
 const columnIndex = ref => {
  let column = 0;
  for (const letter of ref.match(/[A-Z]+/i)?.[0]?.toUpperCase() || 'A') column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
 };
 return [...doc.getElementsByTagNameNS('*','row')].map(row => {
  const values = [];
  for (const cell of row.getElementsByTagNameNS('*','c')) {
   const index = cell.hasAttribute('r') ? columnIndex(cell.getAttribute('r')) : values.length;
   const inline = cell.getElementsByTagNameNS('*','is')[0];
   const raw = cell.getElementsByTagNameNS('*','v')[0]?.textContent ?? '';
   let value = raw;
   if (cell.getAttribute('t') === 's') value = sharedStrings[Number(raw)] ?? '';
   else if (inline) value = [...inline.getElementsByTagNameNS('*','t')].map(node => node.textContent).join('');
   values[index] = value;
  }
  return values;
 });
}

function readWorkbookSheets(entries, fileName) {
 const workbookXml = entries.get('xl/workbook.xml'), relationshipsXml = entries.get('xl/_rels/workbook.xml.rels');
 const sharedXml = entries.get('xl/sharedStrings.xml'), sheets = [];
 const sharedStrings = sharedXml ? [...new DOMParser().parseFromString(sharedXml,'application/xml').getElementsByTagNameNS('*','si')].map(item => [...item.getElementsByTagNameNS('*','t')].map(node => node.textContent).join('')) : [];
 const addSheet = (xml,name) => {
  const rows = worksheetRows(xml,sharedStrings);
  rows.sheetName = name;
  rows.fileName = fileName;
  sheets.push({name,fileName,rows});
 };
 if (workbookXml && relationshipsXml) {
  const workbookDoc = new DOMParser().parseFromString(workbookXml,'application/xml');
  const relationshipsDoc = new DOMParser().parseFromString(relationshipsXml,'application/xml');
  const targets = new Map([...relationshipsDoc.getElementsByTagNameNS('*','Relationship')].map(item => [item.getAttribute('Id'),item.getAttribute('Target')]));
  for (const item of workbookDoc.getElementsByTagNameNS('*','sheet')) {
   const relation = item.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id') || item.getAttribute('r:id');
   const target = targets.get(relation);
   if (!target) continue;
   const base = target.startsWith('/') ? [] : ['xl'];
   for (const part of target.split('/')) {
    if (part === '..') base.pop();
    else if (part && part !== '.') base.push(part);
   }
   const xml = entries.get(base.join('/'));
   if (xml) addSheet(xml,item.getAttribute('name') || `工作表${sheets.length + 1}`);
  }
 }
 if (!sheets.length) {
  [...entries].filter(([entry]) => /^xl\/worksheets\/[^/]+\.xml$/.test(entry)).forEach(([,xml],index) => addSheet(xml,`工作表${index + 1}`));
 }
 return sheets;
}

const textCell = (row, index) => String(row?.[index] ?? '').trim();
const normalizeId = value => String(value).replace(/[\s\-—_]/g, '').toUpperCase();
const genericCues = {
 V01: /无人照护|无人监护|无监护|监护缺失|缺乏监护|无人照管|失管|照护缺口|照料缺失|监护人失联|无力监管|无其他安全可托付的照护人|监护空档|照护空档|照护人长期不在身边/,
 V02: /基本生活缺口|缺衣少食|供养不足|必要医疗缺失|医疗需求未满足|无人供养|经常挨饿|家庭生活困难|生活来源不稳定|基本生活无保障/,
 V03: /无固定住所|露宿|住所不安全|居住环境危险|租住.{0,8}安全隐患|独自租住|居住条件.{0,8}(?:危险|不安全)/,
 V04: /危险接触|接触危险人员|接触高危人员|高危人员接触|危险人员接近|被.{0,8}拉拢|陌生成年网友.{0,8}(?:高频私聊|收受.{0,5}礼物)|与.{0,8}(?:高危|危险)人员.{0,8}(?:接触|交往|来往)/,
 V05: /(?:遭受|遭到|被).{0,14}(?:家暴|家庭暴力|虐待)|照护者殴打|家庭暴力|家长殴打|父[亲母].{0,4}殴打|监护人.{0,6}(?:打骂|殴打|虐待)|遭父母.{0,6}(?:打骂|殴打)/,
 V06: /失学|辍学|长期缺课|长期旷课|教育中断|无法入学|无故旷课|旷课\s*\d|旷课多次|多次旷课|频繁旷课|逃学|长期未到校|长期不到校|长期不在校/,
 V07: /求助未得到保护|保护措施未落实|支持服务中断|反复求助无回应|求助无果|求助渠道不畅|反映后未获.{0,6}跟进|求助后.{0,8}(?:未处理|未跟进|无人回应)|保护介入.{0,8}(?:中断|缺位|未落实)/,
 V08: /(?:被|遭受|遭到|受到|遭).{0,14}(?:欺凌|霸凌|羞辱|孤立|排挤|起侮辱性绰号)|受欺凌|被关系控制|被起.{0,5}(?:绰号|外号)|被同学.{0,8}(?:孤立|排挤)|遭同学.{0,8}(?:孤立|排挤)/,
 V09: /(?:被|遭受|遭到|受到|遭).{0,14}(?:殴打|打伤|勒索|敲诈|围殴)|遭受肢体侵害|被多人围殴|被强拿.{0,8}(?:财物|钱财)/,
 V10: /被网暴|遭受网络侵害|(?:遭受|遭到|被).{0,10}(?:网络辱骂|网暴)|隐私被曝光|私密信息泄露|(?:遭|被).{0,15}(?:造谣|恶意修图|曝光.{0,6}隐私)|被传播.{0,8}(?:照片|视频|隐私)|被恶意P图|遭网络辱骂/,
 V11: /(?:遭受|遭到|被).{0,14}(?:性侵|性骚扰|性剥削)|(?:私密影像|私密照片|裸照|性影像).{0,8}(?:被传播|被散布|被公开|遭泄露)|(?:被传播|被散布|被公开|遭泄露).{0,8}(?:私密影像|私密照片|裸照|性影像)|被性影像胁迫|私密影像胁迫(?!他人)|被诱拍.{0,6}(?:私密|裸露)|被迫拍摄.{0,8}(?:私密|裸露)/,
 V12: /被诱骗|被要求秘密会面|被操控关系|被诱导会面|被.{0,8}(?:诱导|引诱)|与陌生成年网友私下见面|言语挑逗|被诱骗.{0,10}(?:见面|接触|离开)/,
 V13: /被骗取钱财|账户被控制|被骗转账|诈骗受害|刷单诱导|被诱导转账|被要求转账.{0,8}(?:解冻|验证|刷流水)/,
 V14: /被强迫劳动|童工剥削|劳动剥削|被迫从事有害活动|被迫从事.{0,8}(?:有害劳动|违法活动|危险活动)|被.{0,10}诱导进入.{0,12}(?:陪侍|劳务)|被招募.{0,10}(?:打工|务工).{0,10}(?:剥削|限制|控制)|被迫从事.{0,10}(?:违法|有害)活动/,
 V15: /被胁迫参与|被诱导参与危险|被迫参与危险活动|被.{0,12}胁迫.{0,16}(?:诈骗|工具人|危险|望风|运送|藏匿|违法活动|打人|动手|斗殴|伤害他人)|被迫.{0,12}(?:开卡|参与|打人|动手|斗殴)|被迫.{0,10}(?:望风|运送|藏匿)|被利用实施.{0,10}(?:违法|犯罪)/,
 V16: /失联|离家出走|去向不明|脱离安全照护|脱离监护|走失|下落不明/,
 I01: /威胁伤害他人|扬言伤人|扬言要打|具体伤害威胁|威胁要打|恐吓同学|威胁同学|扬言报复|准备报复|扬言.{0,8}(?:打|伤|杀)|恐吓.{0,8}(?:同学|他人)/,
 I02: /(?:殴打|打伤|围殴|推搡).{0,8}(?:他人|同学|学生|女生|男生)|实施肢体攻击|主动攻击他人|(?:聚众|结伙|参与).{0,6}(?:打架)?斗殴|打架斗殴|群殴/,
 I03: /羞辱他人|排挤他人|控制同学|实施欺凌|欺凌同学|欺负同学|排挤控制.{0,8}同学|欺凌.{0,8}(?:学生|女生|男生)|带头.{0,8}(?:排挤|孤立|欺负)|强迫.{0,8}同学.{0,8}(?:服从|听从)/,
 I04: /网暴他人|网络辱骂他人|网络辱骂同学|传播他人隐私|网络侵害他人|建群辱骂|转发丑化对方|曝光他人隐私|传播.{0,8}(?:同学|他人).{0,8}(?:照片|视频|隐私|私密影像|裸照)|发布.{0,8}(?:隐私照片|私密影像|裸照|侮辱内容)|恶意P图.{0,8}(?:传播|发布)/,
 I05: /性骚扰他人|猥亵他人|强迫他人发生性行为|性影像胁迫他人|强迫.{0,8}(?:拍摄|发送).{0,8}(?:裸照|私密影像)/,
 I06: /勒索他人|敲诈他人|敲诈同学|胁迫侵财|强拿.{0,8}(?:财物|钱财)|索要保护费|收取保护费|强索.{0,8}(?:财物|钱财)|逼迫.{0,8}(?:交钱|给钱)/,
 I07: /盗窃|偷窃|诈骗他人财物|骗取他人钱财|偷拿.{0,8}(?:文具|现金|财物)|顺手牵羊|拉车门.{0,8}(?:盗窃|偷窃|拿走)/,
 I08: /故意毁坏|故意损毁|砸毁|破坏公物|打砸.{0,8}(?:财物|设施|公物)|砸坏.{0,8}(?:物品|设施|公物)/,
 I09: /携刀|携带.{0,4}(?:刀具|管制刀具|危险器物)|准备凶器|持械|危险器物准备|将.{0,5}刀带入.{0,6}(?:校园|学校)|随身携带.{0,8}(?:刀|凶器)|携带.{0,6}(?:匕首|弹簧刀|管制器具)/,
 I10: /组织围殴|召集多人.{0,8}(?:殴打|伤害|欺凌)|组织欺凌|组织侵害|纠集.{0,8}(?:人员|同学).{0,8}(?:围殴|殴打)|组织.{0,8}(?:(?:多人|同学|学生).{0,8})?(?:围殴|殴打|打架|斗殴|欺凌)|带头.{0,8}(?:召集|纠集|组织).{0,8}(?:人员|同学|多人)/,
 I11: /招募他人参与侵害|控制他人|利用未成年人实施|胁迫他人实施|强迫.{0,8}同学望风|逼迫.{0,8}(?:同学|他人).{0,8}(?:望风|参与|动手)|指使.{0,8}(?:同学|他人).{0,8}(?:打人|偷窃|望风)/,
 I12: /纵火|投放有害物|危险驾驶|实施公共危险行为|无证驾驶.{0,20}(?:飙车|炸街)|企图.{0,8}纵火|无证.{0,8}(?:驾驶|骑行).{0,12}(?:飙车|炸街)|危险驾驶.{0,8}(?:危及|撞伤|行人)/
};
const cueNames = {
 V01:'监护与照护缺口', V02:'基本生活与医疗缺口', V03:'居住安全', V04:'危险人员接触',
 V05:'家庭暴力与虐待', V06:'教育中断', V07:'保护支持中断', V08:'欺凌与关系侵害',
 V09:'肢体侵害与胁迫', V10:'网络侵害', V11:'性侵害与性剥削', V12:'诱骗与操控',
 V13:'财产侵害', V14:'劳动剥削', V15:'被迫参与危险活动', V16:'失联与照护脱离',
 I01:'伤害威胁', I02:'肢体攻击', I03:'欺凌与关系侵害行为', I04:'网络侵害行为',
 I05:'性侵害行为', I06:'敲诈与胁迫侵财', I07:'盗窃与诈骗行为', I08:'财物毁损',
 I09:'危险器物准备', I10:'组织侵害', I11:'控制与利用他人', I12:'公共危险行为'
};
const directionWeights = {v:[8,5,5,5,9,4,4,6,8,6,12,6,4,6,6,6], i:[8,12,8,8,12,10,6,6,6,8,10,6]};
const pairRules = {v:[['VE1',0,3,.04],['VE2',6,7,.03],['VE3',2,15,.03],['VE4',1,13,.02]], i:[['IE1',0,8,.05],['IE2',1,9,.04],['IE3',2,3,.03]]};
const coreUnits = {v:[0,1,2,3,4,8,10,11,13,14,15], i:[0,1,4,5,8,9,10,11]};
const incidentUnits = [4,7,8,9,10,11,12,13,14];
const emptyValues = /^(?:UNKNOWN|待核|待查|未核|不详|未知|暂无资料|不清楚|未填写|[-—/]+)$/i;
const noValues = /^(?:无|否|没有|未发生|未发现|未见异常|正常|不存在|已排除|0|false|no|n)$/i;
const yesValues = /^(?:有|是|存在|阳性|1|true|yes|y)$/i;

function sheetTable(sheet, index = 0) {
 const input = Array.isArray(sheet) ? sheet : sheet.rows;
 const nonempty = (input || []).map((row, rowIndex) => ({row, rowIndex})).filter(({row}) => row?.some(value => String(value ?? '').trim()));
 let headerAt = 0;
 // Title rows and blank rows are common in business workbooks.
 while (headerAt + 1 < nonempty.length && nonempty[headerAt].row.filter(value => String(value ?? '').trim()).length === 1 && nonempty[headerAt + 1].row.filter(value => String(value ?? '').trim()).length > 1) headerAt++;
 const header = nonempty[headerAt]?.row || [];
 const data = nonempty.slice(headerAt + 1);
 const width = data.reduce((maximum,entry) => Math.max(maximum,entry.row.length),header.length);
 return {
  headers: Array.from({length:width}, (_, col) => textCell(header,col) || `未命名列${col + 1}`), data,
  name: sheet.name || input?.sheetName || `工作表${index + 1}`,
  fileName: sheet.fileName || input?.fileName || ''
 };
}

function readGrade(value) {
 const raw = String(value ?? '').trim();
 if (!raw || emptyValues.test(raw)) return null;
 if (/^(NA|不适用)$/i.test(raw)) return 'NA';
 if (noValues.test(raw)) return 0;
 const number = Number(raw);
 if (Number.isInteger(number) && number >= 0 && number <= 3) return number;
 return null;
}

function collectRelatedCases(sheets, { alignByRow = false } = {}) {
 const records = [], parents = [], identities = new Map();
 let rowNumber = 0;
 for (const [sheetIndex, sheet] of sheets.entries()) {
  const table = sheetTable(sheet, sheetIndex);
  const idColumns = table.headers.map((header, col) => /^(?:.*(?:编号|案号|学籍号|档案号|身份证号|证件号码)|(?:个案|对象|儿童|学生|脱敏)?ID|case(?:\s*id)?|学生号)$/i.test(header.replace(/\s+/g,'')) && !/事件|记录|流水|表单|家庭|监护人|父亲|母亲/.test(header) ? col : -1).filter(col => col >= 0);
  const templateSummary = table.headers.includes('典型场景摘要') && table.headers.some(header => /^V基础分/.test(header));
  for (const {row, rowIndex} of table.data) {
   rowNumber++;
   const ids = idColumns.map(col => textCell(row,col)).filter(value => value && !emptyValues.test(value));
   const source = [table.fileName,table.name,`第${rowIndex + 1}行`].filter(Boolean).join(' · ');
   const facts = [];
   table.headers.forEach((header,col) => {
    const value = textCell(row,col);
    if (value) facts.push({header,value,source,isId:idColumns.includes(col),templateSummary});
   });
   const detail = pattern => facts.find(fact => pattern.test(fact.header))?.value || '';
   const person = detail(/年龄.*性别.*群体/).split(/[\/／]/);
   const name = detail(/^(?:姓名|学生姓名|儿童姓名|未成年人姓名|对象姓名|name)$/i).replace(/\s/g,'');
   const identity = {
    certificate:detail(/身份证|证件号码/), birth:detail(/出生日期|出生年月|生日|birthday/i),
    gender:detail(/^(?:性别|gender|sex)$/i) || person[1] || '', school:detail(/^(?:学校|就读学校|所在学校|学校名称)$/)
   };
   const index = records.length;
   records.push({id:ids[0] || `GEN-${String(rowNumber).padStart(4,'0')}`,alias:ids[1] || '',ids,name,identity,facts,source,tableSource:[table.fileName,table.name].filter(Boolean).join(' · '),sheetIndex,rowIndex});
   parents.push(index);
  }
 }
 if (!records.length) throw new Error('所选表格没有数据行，请选择含有记录的工作表');
 const root = index => {
  while (parents[index] !== index) { parents[index] = parents[parents[index]]; index = parents[index]; }
  return index;
 };
 const join = (left,right) => { parents[root(right)] = root(left); };
 records.forEach((record,index) => {
  record.ids.forEach(id => {
   const key = normalizeId(id);
   if (identities.has(key)) join(index,identities.get(key));
   else identities.set(key,index);
  });
 });
 if (alignByRow) {
  const rowsBySheet = new Map();
  records.forEach((record,index) => {
   if (!rowsBySheet.has(record.sheetIndex)) rowsBySheet.set(record.sheetIndex,new Map());
   rowsBySheet.get(record.sheetIndex).set(record.rowIndex,index);
  });
  const sheetRows = [...rowsBySheet.values()];
  if (sheetRows.length > 1 && sheetRows.every(rows => rows.size === sheetRows[0].size)) {
   for (const rowIndex of sheetRows[0].keys()) {
    const rowRecords = sheetRows.map(rows => rows.get(rowIndex)).filter(index => index !== undefined);
    rowRecords.slice(1).forEach(index => join(rowRecords[0],index));
   }
  }
 }
 const names = new Map();
 records.forEach((record,index) => {
  if (!record.name || emptyValues.test(record.name) || /^(?:无|匿名|佚名|某某|张某|李某)$/.test(record.name)) return;
  if (!names.has(record.name)) names.set(record.name,[]);
  names.get(record.name).push(index);
 });
 // Use names only where all known identity details agree and each source names one person.
 for (const indices of names.values()) {
  const known = key => new Set(indices.map(index => normalizeId(records[index].identity[key])).filter(Boolean));
  if (['certificate','birth','gender','school'].some(key => known(key).size > 1)) continue;
  const bySheet = new Map();
  indices.forEach(index => {
   const key = records[index].sheetIndex;
   if (!bySheet.has(key)) bySheet.set(key,new Set());
   bySheet.get(key).add(root(index));
  });
  if ([...bySheet.values()].some(roots => roots.size > 1)) continue;
  indices.slice(1).forEach(index => join(indices[0],index));
 }
 const cases = new Map();
 records.forEach((record,index) => {
  const key = root(index);
  if (!cases.has(key)) cases.set(key,{id:record.id,alias:record.alias,name:record.name,facts:[],sources:new Set(),issues:[],hasId:false,records:[],association:[]});
  const item = cases.get(key);
  item.facts.push(...record.facts);
  item.sources.add(record.tableSource);
  item.records.push({source:record.source,table:record.tableSource});
  item.hasId ||= record.ids.length > 0;
  if (!item.name) item.name = record.name;
  if (!item.alias && record.id !== item.id) item.alias = record.id;
 });
 for (const item of cases.values()) {
  item.association.push(item.records.length > 1 ? `已汇总 ${item.records.length} 条记录，覆盖 ${item.sources.size} 张来源表` : '单条记录参与全体数据研判');
  if (item.records.length > 1) item.association.push(alignByRow ? '按所选工作表相同行号关联' : item.name ? '按共同标识或同名且已知身份信息一致关联' : '按共同个案编号、证件号码或脱敏标识关联');
 }
 const usedIds = new Set();
 for (const item of cases.values()) {
  const initial = item.id;
  let suffix = 2;
  while (usedIds.has(item.id)) item.id = `${initial}-${suffix++}`;
  usedIds.add(item.id);
 }
 return [...cases.values()];
}

function passiveRole(text, index) {
 const before = text.slice(0,index);
 const passive = Math.max(before.lastIndexOf('被'), before.lastIndexOf('遭受'), before.lastIndexOf('遭到'));
 return passive >= 0 && !/之后|随后|后又|后|转而|反击/.test(before.slice(passive));
}

function cueMatches(text, pattern, direction = '') {
 const matches = [...text.matchAll(new RegExp(pattern.source,'g'))];
 return matches.map(match => {
  const before = text.slice(0,match.index);
  const negative = /(?:未曾|未见|没有|并无|不曾|已排除|否认|未发生|未出现|未发现|无)(?:任何|明显|相关|曾经|曾|反复|持续|长期|经常|多次|近期|该生|本人|其|遭到|遭受|存在|发生|实施|过|的|有|被|此类|该类|情况|迹象|行为|记录|证据|\s){0,8}$/.test(before) || /未$/.test(before) || /(?:无|未见|未发现)[^，,。；;但却且并有出现被遭]{1,18}[与及和、]$/.test(before);
  const uncertain = /疑似|可能|据传|传闻|待核实|是否|不确定|尚未证实/.test(text);
  const roleUnclear = direction === 'I' && (passiveRole(text,match.index) || (/(?:同学|他人|家长|父亲|母亲|监护人)(?:曾|正在|多次|反复|当场|对其|对该生|对本人)?$/.test(before) && !/(?:向|对)\s*(?:同学|他人)$/.test(before)));
  return {match:match[0],index:match.index,negative,uncertain,roleUnclear};
 }).filter(match => !match.roleUnclear);
}

function contentEvidence(item) {
 const evidence = [], context = [], urgentClues = [], protective = [], reportedRisk = [];
 const acuteRules = [
  ['HV01',/(?:被|遭受|遭到).{0,14}(?:性侵|性剥削)/,'V'],
  ['HV02',/正在被殴打|被殴打.{0,8}重伤|被威胁杀害|严重.{0,5}(?:家暴|虐待|殴打|欺凌)/,'V'],
  ['HI01',/(?:携带|随身携带).{0,8}(?:刀具|凶器|危险器物).{0,12}(?:威胁|扬言|准备报复)|刀带入.{0,12}准备报复|(?:易燃物|汽油|打火机).{0,12}(?:企图|准备|扬言).{0,8}纵火|企图纵火|准备纵火|即将实施严重伤害/,'I'],
  ['HI02',/持械威胁|正在围殴|持械围殴/,'I'],
  ['C01',/自杀计划|正在自伤|正在割腕|准备跳楼|服药自杀|约死/,'C']
 ];
 for (const fact of item.facts) {
  const {header,value,source} = fact;
  if (fact.isId || /^(?:年龄|性别|群体|人员类型|对象类型|人员类别|儿童类别|岁数|姓名|名字|身份证号|住址|地址|电话|联系方式|学校|班级|业务来源|验证机制|.*处置要点|.*保护资源.*|年龄[\/／]性别[\/／]群体|age|gender|sex|group)$/i.test(header)) continue;
  if (/^[VI]E\d|^HV标记|^HI标记|^C标记|紧急标记|^[VI](?:基础|交互|覆盖|最终|升级|触发)|^[VI]0\./i.test(header)) continue;
  if (/^[VI]\d{1,2}\b/i.test(header) && readGrade(value) !== null) continue;
  if (emptyValues.test(value)) continue;
  if (/分级|风险等级|预警等级|风险程度|风险级别/.test(header)) {
   const level = /极高/.test(value) ? 4 : /高风险|高危|高关注|红色/.test(value) ? 3 : /中风险|中危|中关注|橙色/.test(value) ? 2 : /低风险|低危|低关注/.test(value) ? 1 : 0;
   reportedRisk.push({text:value,header,source,level});
   continue;
  }
  const headerHasCue = Object.values(genericCues).some(pattern => pattern.test(header)) || acuteRules.some(([,pattern]) => pattern.test(header));
  const booleanAnswer = noValues.test(value) || yesValues.test(value);
  const text = headerHasCue ? `${header.replace(/^是否/,'')} ${value}` : value;
  const clauses = text.split(/[；;。！!？?\n，,]/).map(clause => clause.trim()).filter(Boolean);
  if (/监护稳定|照护稳定|照护正常|正常出勤|出勤正常|按时到校|无异常|无冲突|支持稳定|生活正常/.test(value)) protective.push({text:value,header,source});
  for (const clause of clauses) {
   for (const [code,pattern] of Object.entries(genericCues)) {
    for (const hit of cueMatches(clause,pattern,code[0])) {
     if (code === 'V16' && /(?:监护人|父亲|母亲|家长)(?:长期|近期|暂时|已|多日)?$/.test(clause.slice(0,hit.index))) continue;
     const negative = (booleanAnswer && noValues.test(value)) || hit.negative;
     const repeated = /多次|反复|持续|长期|经常|多人|多名|[2-9]\d*次/.test(clause);
     const severe = /正在|重伤|严重伤害|性侵|性剥削|持械.{0,6}(?:围殴|伤|攻击|威胁)|严重.{0,5}(?:家暴|虐待|殴打|欺凌)|刀.{0,12}(?:报复|伤)|企图纵火|准备纵火/.test(clause);
     const grade = negative ? 0 : severe ? 3 : repeated ? 2 : 1;
     evidence.push({code,name:cueNames[code],grade,negative,uncertain:hit.uncertain,text:value,header,source,matched:hit.match,templateSummary:fact.templateSummary});
    }
   }
   for (const [code,pattern,direction] of acuteRules) {
    const hit = cueMatches(clause,pattern,direction).find(hit => !hit.negative);
    if (hit && !(booleanAnswer && noValues.test(value))) urgentClues.push({code,text:value,header,source});
   }
   const contextPattern = /失眠|拒绝返校|情绪低落|心理困扰|抑郁|自伤|自杀|打架|斗殴|欺凌|勒索|殴打|性侵|威胁|管制器具/;
   if (cueMatches(clause,contextPattern).some(hit => !hit.negative) && !(booleanAnswer && noValues.test(value))) context.push({text:value,header,source});
  }
   const armedGroupFight = /(?:聚众|结伙).{0,6}斗殴.{0,12}携带.{0,4}(?:刀具|管制刀具)|携带.{0,4}(?:刀具|管制刀具).{0,12}(?:聚众|结伙).{0,6}斗殴/;
   const combinedUrgent = cueMatches(value,armedGroupFight,'I').find(hit => !hit.negative);
   if (combinedUrgent && !(booleanAnswer && noValues.test(value))) urgentClues.push({code:'HI02',text:value,header,source});
 }
 const unique = values => [...new Map(values.map(value => [[value.code,value.header,value.source,value.text,value.negative].join('|'),value])).values()];
 return {evidence:unique(evidence),context:unique(context),urgentClues:unique(urgentClues),protective:unique(protective),reportedRisk:unique(reportedRisk)};
}

function structuredFields(item) {
 const units = {}, pairStates = {}, flags = {v:'',i:'',c:''}, issues = [];
 for (const {header,value,source} of item.facts) {
  const match = header.match(/^([VI])\s*0?(\d{1,2})(?=$|\s|[（(:：_])/i);
  if (match) {
   const code = `${match[1].toUpperCase()}${match[2].padStart(2,'0')}`;
   if (!genericCues[code]) continue;
   const grade = readGrade(value);
   if (grade === null && !emptyValues.test(value)) issues.push(`${code} 的“${value}”作为原文保留，档位待核`);
   if (units[code] !== undefined && units[code] !== null && grade !== null && units[code] !== grade) issues.push(`${code} 存在不同记录，请核对时间及档位`);
   const previous = units[code];
   units[code] = typeof previous === 'number' && typeof grade === 'number' ? Math.max(previous,grade) : previous ?? grade;
  }
  const pair = header.match(/^([VI]E[1-4])\s*(?:\(z\)|（z）|关联状态|_z)$/i);
  if (pair) {
   const state = /^(0|1)$/.test(value) ? Number(value) : null, code = pair[1].toUpperCase();
   if (pairStates[code] !== undefined && pairStates[code] !== null && state !== null && pairStates[code] !== state) issues.push(`${code} 关联状态冲突，请核实`);
   pairStates[code] = Math.max(pairStates[code] ?? -1,state ?? -1);
   if (pairStates[code] < 0) pairStates[code] = null;
  }
  const flagKey = /^HV标记$/.test(header) ? 'v' : /^HI标记$/.test(header) ? 'i' : /^C标记$/.test(header) ? 'c' : '';
  if (flagKey) {
   const positive = /^(?:HV|HI|C)\d{2}|^阳性$/.test(value);
   if (!flags[flagKey] || positive) flags[flagKey] = value;
   if (/^待核\s+(?:HV|HI|C)/.test(value)) issues.push(`${source} 含紧急待核记录`);
  }
 }
 return {units,pairStates,flags,issues};
}

function calculateDirection(direction, units, links, flags, structured) {
 const weights = directionWeights[direction], core = coreUnits[direction];
 const grades = weights.map((_,index) => units[`${direction.toUpperCase()}${String(index + 1).padStart(2,'0')}`] ?? null);
 let base = 0, unknownWeight = 0, coverage = 0;
 grades.forEach((grade,index) => {
  if (grade === null) { unknownWeight += weights[index]; return; }
  coverage += weights[index];
  if (typeof grade === 'number') base += weights[index] * grade / 3;
 });
 let knownInteraction = 0, interactionLow = 0, interactionHigh = 0;
 pairRules[direction].forEach(([id,left,right,beta]) => {
  const link = links.find(item => item.id === id), a = grades[left], b = grades[right];
  const xLow = typeof a === 'number' ? a / 3 : 0, yLow = typeof b === 'number' ? b / 3 : 0;
  const xHigh = a === null ? 1 : xLow, yHigh = b === null ? 1 : yLow;
  if (link.z === 1) {
   interactionLow += beta * Math.min(xLow,yLow);
   interactionHigh += beta * Math.min(xHigh,yHigh);
   if (a !== null && b !== null) {
    knownInteraction += beta * Math.min(xLow,yLow);
    link.delta = (100 - base) * beta * Math.min(xLow,yLow);
   }
  } else if (link.z === null) interactionHigh += beta * Math.min(xHigh,yHigh);
 });
 const score = base + (100 - base) * knownInteraction, delta = score - base;
 const low = base + (100 - base) * interactionLow, baseHigh = Math.min(100,base + unknownWeight), high = baseHigh + (100 - baseHigh) * interactionHigh;
 const triggers = [];
 let supported = base < 30 ? 1 : base < 55 ? 2 : base < 75 ? 3 : 4;
 if (direction === 'v') {
  if (grades.some(grade => grade === 2)) triggers.push('FV1');
  if (grades.some(grade => grade === 3)) triggers.push('FV2');
  if (core.some(index => typeof grades[index] === 'number' && grades[index] >= 2)) triggers.push('FV3');
  if (incidentUnits.some(index => typeof grades[index] === 'number' && grades[index] >= 1)) triggers.push('FV4');
 } else {
  if (grades.some(grade => typeof grade === 'number' && grade >= 1)) triggers.push('FI1');
  if (grades.some(grade => grade === 3)) triggers.push('FI2');
  if (core.some(index => typeof grades[index] === 'number' && grades[index] >= 2)) triggers.push('FI3');
 }
 triggers.forEach(rule => { supported = Math.max(supported,['FV2','FV3','FI2','FI3'].includes(rule) ? 3 : 2); });
 const positive = /^(?:(?:待核\s*)?(?:HV|HI)\d{2}|阳性)$/.test(String(flags[direction] || ''));
 if (positive) { triggers.push(direction === 'v' ? 'EH-V' : 'EH-I'); supported = 4; }
 const checked = value => Boolean(value) && !emptyValues.test(value) && !value.startsWith('待核');
 const ready = coverage >= 80 && core.every(index => grades[index] !== null) && checked(flags[direction]);
 const hasSignal = grades.some(grade => typeof grade === 'number' && grade > 0);
 const level = hasSignal || positive ? supported : 1;
 const provisional = false;
 return {base,delta,score,low,high,coverage,level,provisional,label:['','低','中','高','极高'][level],triggers,pairStatus:links.filter(link => link.id.startsWith(direction === 'v' ? 'VE' : 'IE') && link.z === 1).map(link => link.id).join('、') || '无'};
}

function reviewCase(item, modelExtraction = null) {
 const fields = structuredFields(item), extracted = modelExtraction || contentEvidence(item), allCodes = Object.keys(genericCues);
 for (const interaction of modelExtraction?.interactions || []) {
  if (fields.pairStates[interaction.id] === undefined) fields.pairStates[interaction.id] = 1;
 }
 const structured = allCodes.every(code => Object.prototype.hasOwnProperty.call(fields.units,code));
 const unitGrades = {...fields.units}, evidence = extracted.evidence;
 const supplemental = evidence.filter(clue => !clue.templateSummary);
 const contentMode = !structured || supplemental.some(clue => !clue.negative);
 if (contentMode) {
  for (const clue of structured ? supplemental : evidence) {
   const previous = unitGrades[clue.code];
   const grade = clue.uncertain && !clue.negative ? 1 : clue.grade;
   if (typeof previous === 'number' && previous === 0 && grade > 0) fields.issues.push(`${clue.code} 汇总采用文字线索对应的预防性关注级别`);
   unitGrades[clue.code] = typeof previous === 'number' ? Math.max(previous,grade) : grade;
  }
 }
 const links = Object.values(pairRules).flat().map(([id]) => {
  const z = fields.pairStates[id] ?? null;
  return {id,z,status:z === null ? 'pending' : z === 1 ? 'linked' : 'unlinked',delta:0};
 });
 const v = calculateDirection('v',unitGrades,links,fields.flags,!contentMode), i = calculateDirection('i',unitGrades,links,fields.flags,!contentMode);
 const metadata = pattern => item.facts.find(fact => pattern.test(fact.header))?.value || '';
 const person = metadata(/年龄.*性别.*群体/).split(/[\/／]/);
 const ageText = metadata(/^(年龄|岁数|age)$/i) || person[0] || '';
 const gender = metadata(/^(性别|gender|sex)$/i) || person[1] || '';
 const group = metadata(/^(群体|群组|对象类别|群体类别|人员类型|对象类型|人员类别|儿童类别|group)$/i) || person.slice(2).join('/') || '';
 const narrative = item.facts.filter(fact => /场景|情形|描述|备注|内容|情况|summary|scenario/i.test(fact.header) && !/处置|验证/.test(fact.header)).map(fact => fact.value);
 const scenario = [...new Set(narrative)].join('；') || item.facts.filter(fact => !fact.isId).slice(0,6).map(fact => `${fact.header} ${fact.value}`).join('；');
 const confirmed = Object.values(fields.flags).filter(value => /^(?:HV|HI|C)\d{2}|^阳性$/.test(value));
 const explicitPending = Object.values(fields.flags).filter(value => /^待核\s+(?:HV|HI|C)/.test(value));
 const candidates = [...new Set(extracted.urgentClues.map(clue => clue.code))].filter(code => !confirmed.some(flag => flag.includes(code)));
 const pendingCodes = explicitPending.map(value => value.match(/(?:HV|HI|C)\d{2}/)?.[0]).filter(Boolean);
 const emergency = [...new Set([...confirmed,...pendingCodes,...candidates])].join('/') || '无';
 const units = Object.fromEntries(allCodes.map(code => [code,unitGrades[code] === null || unitGrades[code] === undefined ? 'UNKNOWN' : String(unitGrades[code])]));
 for (const [direction,result] of [['v',v],['i',i]]) {
  const positive = evidence.filter(clue => clue.code.startsWith(direction.toUpperCase()) && !clue.negative);
  const tentative = evidence.filter(clue => clue.code.startsWith(direction.toUpperCase()) && clue.uncertain && !clue.negative);
  const hasSignal = Object.entries(unitGrades).some(([code,value]) => code.startsWith(direction.toUpperCase()) && typeof value === 'number' && value > 0);
  result.conclusion = result.level === 1 && !hasSignal ? '一级 · 常规关注' : `${levelShort[result.level]} · ${['','','重点关注','高度关注','紧急关注'][result.level] || '一般关注'}`;
  result.reason = positive.length ? `综合 ${new Set(positive.map(clue => clue.code)).size} 类内容线索形成结论` : hasSignal ? '综合已提供的要素档位及关联记录形成结论' : '根据当前导入内容完成研判，纳入常规关注';
 }
 const jointFindings = [];
 const has = codes => codes.some(code => typeof unitGrades[code] === 'number' && unitGrades[code] > 0);
 const psychological = extracted.context.some(clue => /失眠|拒绝返校|情绪低落|心理困扰|抑郁|自伤|自杀/.test(clue.text));
 if (has(['V01','V03','V16']) && has(['V05','V08','V09','V11','V12'])) jointFindings.push('照护或居住安全缺口与受侵害线索叠加，优先落实安全照护及保护支持');
 if (has(['V05','V08','V09','V10','V11']) && has(['I01','I02','I03','I09','I10'])) jointFindings.push('受侵害与攻击、威胁线索并存，联合开展受害保护、冲突降级和行为支持');
 if (has(['I09']) && has(['I01','I02','I10','I12'])) jointFindings.push('危险器物与威胁或攻击线索并存，优先开展现场安全干预');
 if (has(['V06']) && has(['V16','V04','V12','V15'])) jointFindings.push('教育中断与校外危险暴露线索并存，联合衔接学校与监护支持');
 if (psychological && evidence.some(clue => clue.code.startsWith('V') && !clue.negative)) jointFindings.push('受侵害线索同时伴随情绪或回避表现，安排保护性访谈及心理支持');
 if (extracted.context.length && !evidence.some(clue => !clue.negative)) jointFindings.push('事件背景包含行为或安全相关描述，纳入综合重点关注并开展保护性访谈');
 const reportedLevel = extracted.reportedRisk.reduce((level,hint) => Math.max(level,hint.level),0);
 if (reportedLevel) jointFindings.push(`综合优先级纳入原记录${['','低风险','中风险','高风险','极高风险'][reportedLevel]}分级`);
 if (item.sources.size > 1) jointFindings.unshift(`综合 ${item.sources.size} 张来源表、${item.records.length} 条记录，双向要素合并计分，同类线索采用最高已支持档位`);
 const priority = Math.max(v.level,i.level,reportedLevel,candidates.length || explicitPending.length || confirmed.length ? 4 : 1,extracted.context.length ? 2 : 1);
 const actions = [];
 if (candidates.length || explicitPending.length || confirmed.length) actions.push('立即关注当前人身安全，衔接现场保护及相应专业支持');
 if (v.level >= 2) actions.push('落实受侵害保护、监护照护和安全接触安排');
 if (i.level >= 2) actions.push('开展冲突降级、行为支持及潜在受害人保护');
 if (psychological) actions.push('安排情绪支持和保护性访谈，持续观察行为变化');
 else if (extracted.context.length && !evidence.some(clue => !clue.negative)) actions.push('结合事件背景开展保护性访谈及日常支持');
 if (reportedLevel >= 2) actions.push('结合原记录分级开展重点回访，联动相关来源部门');
 if (!actions.length) actions.push('纳入常规关爱回访，持续记录照护、在校及行为变化');
 const support = [metadata(/保护资源P1与处置要点/),...actions].filter(Boolean).join('。');
 return {
  id:item.id, alias:item.alias, name:item.name, age:Number(ageText.match(/\d{1,2}/)?.[0] || 0), gender, group,
  source:[...item.sources].join('、'), scenario, v, i, emergency, confirmedEmergency:emergency !== '无',
  candidateEmergency:false, support, units, links,
  mode:contentMode ? 'content' : 'structured', validation:'基于本次所选全部表格进行本地规则联合研判，分数表示已识别线索的加权强度',
  evidence, contextEvidence:extracted.context, urgentEvidence:extracted.urgentClues, protectiveEvidence:extracted.protective,
  reportedRisk:extracted.reportedRisk, reportedLevel, priority, priorityLabel:['','常规关注','重点关注','高度关注','紧急关注'][priority],
  jointFindings:jointFindings.length ? jointFindings : ['已综合全部现有字段，按具体线索输出双向关注级别及行动建议'],
  association:item.association, recordCount:item.records.length, sourceCount:item.sources.size, actions,
  followups:[], rawFacts:item.facts, dataNotes:fields.issues
 };
}

function parseWorkbookSheets(entries, options = {}) {
 const sheets = Array.isArray(entries) ? entries : readWorkbookSheets(entries,'');
 return collectRelatedCases(sheets,options).map(item => reviewCase(item));
}
export { readZipEntries, readWorkbookSheets, parseWorkbookSheets, sheetTable, collectRelatedCases, reviewCase, contentEvidence, cueNames, pairRules };
