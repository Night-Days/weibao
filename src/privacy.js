const emptyIdentity = /^(?:无|暂无|未知|不详|未填写|未提供|不适用|保密|NA|N\/A|NULL|UNKNOWN|[-—*]+)$/i;
const identityFields = [
  [/姓名|名字|^(?:full|student|child|guardian|father|mother|contact)?_?name$/i, '姓名'],
  [/身份证|证件|护照|学籍号|学生号|社保号|passport|identity[\s_]?number/i, '证件号'],
  [/电话|手机|联系方式|联系电话|phone|mobile|tel(?:ephone)?/i, '电话'],
  [/邮箱|电子邮件|e[\s_-]?mail/i, '邮箱'],
  [/^(?:(?:家庭|居住|详细|现居|通讯|联系|户籍|户口|现住)?(?:住址|地址)|(?:home|residential|postal)?_?address)$/i, '地址'],
  [/^(?:(?:就读|所在|在读|原就读|现就读|毕业)?学校(?:名称)?|校名|school_?name|school)$/i, '学校'],
  [/^(?:(?:就读|所在|在读)?班级|班别|class(?:_?name)?)$/i, '班级'],
  [/出生日期|出生年月|生日|birthday|date[\s_]?of[\s_]?birth|^dob$/i, '出生日期'],
  [/^(?:银行卡(?:号)?|银行账号|账户号码|(?:微信|QQ|社交)?(?:号|号码|账号)|(?:bank|wechat|qq)?_?account(?:_?number)?)$/i, '账号'],
];
const inlineIdentity = /((?:姓名|监护人姓名|父亲姓名|母亲姓名|联系人姓名|身份证号(?:码)?|证件号码|手机号(?:码)?|联系电话|家庭住址|家庭地址|详细地址|住址|学校|班级|出生日期)\s*[:：=]\s*)([^，,；;。\n]+)/g;

function identityType(header, value) {
  const normalized = String(header).replace(/\s+/g, '');
  if (/^(?:监护人|父亲|母亲|家长|联系人|紧急联系人)$/.test(normalized)
    && /^[\p{Script=Han}·]{2,8}$/u.test(String(value).trim())) return '姓名';
  return identityFields.find(([pattern]) => pattern.test(normalized))?.[1];
}

function maskIdentity(value, type) {
  const text = String(value).trim();
  if (!text || emptyIdentity.test(text) || text.includes('已脱敏') || text.includes('*')) return text;
  if (type === '姓名') return `${[...text][0]}**`;
  if (type === '电话') {
    const mobile = text.match(/^(?:(?:\+?86|0086)[ -]?)?(1[3-9]\d)[ -]?\d{4}[ -]?(\d{4})$/);
    return mobile ? `${mobile[1]}****${mobile[2]}` : text.replace(/\d(?=(?:\D*\d){4})/g, '*');
  }
  if (type === '邮箱') return '[邮箱已脱敏]';
  return `[${type}已脱敏]`;
}

// Apply only after association and assessment so masking cannot merge distinct people.
export function redactAssessmentResults(items, sourceFiles = []) {
  const replacements = new Map();
  const remember = (value, type) => {
    const text = String(value ?? '').trim();
    const masked = maskIdentity(text, type);
    if (text.length >= 2 && masked !== text) replacements.set(text, masked);
  };
  const collect = value => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(inlineIdentity)) {
        remember(match[2], identityType(match[1].replace(/[:：=]\s*$/, ''), match[2]));
      }
    } else if (Array.isArray(value)) {
      value.forEach(collect);
    } else if (value && typeof value === 'object') {
      if (typeof value.header === 'string' && value.value !== undefined) {
        const type = identityType(value.header, value.value);
        if (type) {
          remember(value.value, type);
          if (type === '姓名') String(value.value).split(/[、，,；;\/]/).forEach(name => remember(name, type));
        }
      }
      Object.values(value).forEach(collect);
    }
  };
  for (const item of items) {
    remember(item.name, '姓名');
    for (const id of [item.id, item.alias]) {
      if (id && /[^\x20-\x7E]|@|\d{8}/.test(id)) remember(id, '标识');
    }
    collect(item);
  }
  const tokens = [...replacements.keys()].sort((left, right) => right.length - left.length);
  const tokenPattern = tokens.length
    ? new RegExp(tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
    : null;
  const redactText = value => {
    const text = tokenPattern ? value.replace(tokenPattern, token => replacements.get(token)) : value;
    return text
      .replace(inlineIdentity, (match, label, identity) => `${label}${maskIdentity(identity, identityType(label.replace(/[:：=]\s*$/, ''), identity))}`)
      .replace(/(?<!\d)(?:\d{17}[\dXx]|\d{15})(?!\d)/g, '[证件号已脱敏]')
      .replace(/(?<!\d)(?:(?:\+?86|0086)[ -]?)?(1[3-9]\d)[ -]?(\d{4})[ -]?(\d{4})(?!\d)/g, '$1****$3')
      .replace(/(?<!\d)(0\d{2,3})[ -]?(\d{7,8})(?:[ -](\d{1,6}))?(?!\d)/g, '$1-****[已脱敏]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[邮箱已脱敏]');
  };
  const redactValue = value => {
    if (typeof value === 'string') return redactText(value);
    if (Array.isArray(value)) return value.map(redactValue);
    if (value && typeof value === 'object') {
      const result = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactValue(entry)]));
      if (typeof value.header === 'string' && value.value !== undefined) {
        const type = identityType(value.header, value.value);
        if (type) result.value = maskIdentity(result.value, type);
      }
      return result;
    }
    return value;
  };
  const usedIds = new Set(items.map(item => item.id));
  const cases = items.map((item, index) => {
    const result = redactValue(item);
    if (result.id !== item.id || /[^\x20-\x7E]|@|\d{8}/.test(String(item.id))) {
      let number = index + 1;
      let id;
      do { id = `CASE-${String(number++).padStart(4, '0')}`; } while (usedIds.has(id));
      result.id = id;
      usedIds.add(id);
    }
    return result;
  });
  return { cases, sourceFiles: sourceFiles.map(redactText) };
}
