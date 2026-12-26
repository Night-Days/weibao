const configuredUrl = (import.meta.env.VITE_ASSESSMENT_API_URL || '').replace(/\/$/, '');

export async function requestModelAssessment(sheets, options, accessToken, signal) {
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let response;
  try {
    response = await fetch(`${configuredUrl}/api/assess`, {
      method: 'POST', headers, signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]),
      body: JSON.stringify({ sheets, options, mode: 'model' }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(error.name === 'TimeoutError' ? '模型研判超时，请分批导入后重试' : '无法连接研判后端，请检查服务是否启动及接口地址');
  }
  let result;
  try { result = await response.json(); }
  catch { throw new Error('后端未返回 JSON，请检查研判接口地址和代理配置'); }
  if (!response.ok) throw new Error(result.error || `研判接口返回 HTTP ${response.status}`);
  if (!Array.isArray(result.cases) || !result.meta) throw new Error('后端研判数据格式不正确');
  return result;
}
