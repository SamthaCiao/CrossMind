/**
 * 将选项里保存的 provider + 覆盖项解析为 OpenAI 兼容 chat/completions 配置。
 * 智谱、DeepSeek、Moonshot、SiliconFlow 等均走同一请求体；仅 Base URL / 默认模型不同。
 */

const PRESETS = {
  zhipu: {
    label: '智谱 GLM（OpenAI 兼容）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    hint: '免费/活动模型名以智谱控制台与文档为准，可改为 glm-4-flash-250414、glm-4-plus 等',
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    hint: '',
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    hint: '',
  },
  moonshot: {
    label: 'Moonshot（Kimi）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    hint: '',
  },
  siliconflow: {
    label: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    hint: '模型名需与 SiliconFlow 控制台一致',
  },
  custom: {
    label: '自定义（完全手动 Base + 模型）',
    baseUrl: '',
    defaultModel: 'gpt-4o-mini',
    hint: '下方 Base URL 需填到 …/v1 这一层（不要带 /chat/completions）',
  },
};

export function listLlmPresets() {
  return Object.entries(PRESETS).map(([id, v]) => ({ id, ...v }));
}

export function resolveOpenAiCompatibleConfig(stored) {
  const provider = stored.llmProvider && PRESETS[stored.llmProvider] ? stored.llmProvider : 'zhipu';
  const row = PRESETS[provider];
  const modelTrim = (stored.aiModel || '').trim();
  const baseFromCustom = (stored.aiBaseUrl || '').trim().replace(/\/$/, '');
  const baseUrl =
    provider === 'custom'
      ? baseFromCustom
      : (row.baseUrl || '').replace(/\/$/, '');
  const model = modelTrim || row.defaultModel;
  const apiKey = (stored.aiApiKey || '').trim();
  return { provider, label: row.label, baseUrl, model, apiKey, hint: row.hint };
}
