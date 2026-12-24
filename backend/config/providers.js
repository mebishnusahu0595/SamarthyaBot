/**
 * AI providers. Model IDs go stale quickly, so this file only holds one default
 * per provider; `samarthya model` reads the live list from the provider itself.
 *
 * fallbackModel: an alias the provider keeps pointing at a current model. It is
 * used when the configured model has been retired.
 */
const PROVIDERS = {
    gemini: { name: 'Google Gemini', tag: 'Free tier', envKey: 'GEMINI_API_KEY', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-helium', fallbackModel: 'gemini-flash-latest', keyUrl: 'https://aistudio.google.com/apikey', embeddingModel: 'gemini-embedding-2' },
    groq: { name: 'Groq', tag: 'Fastest', envKey: 'GROQ_API_KEY', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'openai/gpt-oss-120b', keyUrl: 'https://console.groq.com/keys' },
    anthropic: { name: 'Anthropic Claude', tag: 'Best for agents', envKey: 'ANTHROPIC_API_KEY', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-5-6', keyUrl: 'https://platform.claude.com/' },
    openai: { name: 'OpenAI', tag: 'GPT-6', envKey: 'OPENAI_API_KEY', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-6-luna', keyUrl: 'https://platform.openai.com/api-keys', embeddingModel: 'text-embedding-3-small' },
    deepseek: { name: 'DeepSeek', tag: 'Budget', envKey: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-flash', keyUrl: 'https://platform.deepseek.com/' },
    qwen: { name: 'Qwen', tag: 'Alibaba', envKey: 'QWEN_API_KEY', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen3.8-flash', keyUrl: 'https://modelstudio.console.alibabacloud.com/', embeddingModel: 'text-embedding-v4' },
    openrouter: { name: 'OpenRouter', tag: '400+ models', envKey: 'OPENROUTER_API_KEY', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openrouter/auto', keyUrl: 'https://openrouter.ai/keys' },
    mistral: { name: 'Mistral AI', tag: 'EU', envKey: 'MISTRAL_API_KEY', baseUrl: 'https://api.mistral.ai/v1', defaultModel: 'mistral-medium-latest', keyUrl: 'https://console.mistral.ai/', embeddingModel: 'mistral-embed' },
    ollama: { name: 'Ollama', tag: 'Offline, private', envKey: null, baseUrl: null, defaultModel: 'qwen3:8b', embeddingModel: 'nomic-embed-text' },
    custom: { name: 'Any OpenAI-compatible server', tag: 'LM Studio, vLLM...', envKey: 'CUSTOM_API_KEY', baseUrl: null, defaultModel: '' },
};

function activeProvider(env = process.env) {
    const id = env.USE_OLLAMA === 'true' ? 'ollama' : (env.ACTIVE_PROVIDER || 'gemini').toLowerCase();
    const p = PROVIDERS[id];
    if (!p) throw new Error(`Unknown ACTIVE_PROVIDER "${id}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`);
    const baseUrl = id === 'ollama' ? (env.OLLAMA_URL || 'http://localhost:11434')
        : id === 'custom' ? env.CUSTOM_BASE_URL
            : env[`${id.toUpperCase()}_BASE_URL`] || p.baseUrl;
    return {
        ...p, id,
        baseUrl: baseUrl?.replace(/\/+$/, ''),
        apiKey: p.envKey ? env[p.envKey] : null,
        model: env.ACTIVE_MODEL || (id === 'ollama' && env.OLLAMA_MODEL) || p.defaultModel,
    };
}

/**
 * Provider used to index documents: the active one if it offers embeddings,
 * otherwise the first other one with a key. Null means keyword search only.
 */
function embeddingProvider(env = process.env) {
    const ids = env.EMBEDDING_PROVIDER ? [env.EMBEDDING_PROVIDER] : [activeProvider(env).id, 'gemini', 'openai', 'mistral', 'qwen'];
    for (const id of ids) {
        const p = PROVIDERS[id];
        const model = env.EMBEDDING_MODEL || p?.embeddingModel;
        if (!model || (p.envKey && id !== 'custom' && !env[p.envKey])) continue;
        return { ...activeProvider({ ...env, USE_OLLAMA: '', ACTIVE_PROVIDER: id }), model };
    }
    return null;
}

module.exports = { PROVIDERS, activeProvider, embeddingProvider };
