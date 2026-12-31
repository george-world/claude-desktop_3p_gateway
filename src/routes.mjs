// Only expose direct models with a supported protocol and tool contract.
export const supported = {
  openai: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4.1-nano'],
  deepseek: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash']
};
const names = { openrouter:'OpenRouter', openai:'OpenAI', deepseek:'DeepSeek' };
const suffix = '/claude-sonnet-4-5';
export const alias = 'openrouter-free' + suffix;
export const free = 'openrouter/free';
const defaultRoute = Object.freeze({ provider:'openrouter', modelId:free, alias });

// OpenRouter IDs also become public price lookup paths. Exclude router aliases and credentials.
export function concreteModel(id) {
  return typeof id === 'string' && id.length <= 200 && !/sk-or-|(?:^|\/)sk-|^openrouter(?:-free)?\//i.test(id)
    && /^[a-z0-9][\w.-]*\/[a-z0-9][\w.+-]*(?::free)?$/i.test(id);
}

export function bind(provider, modelId) {
  if (provider === 'openrouter' ? !concreteModel(modelId) :
      !Object.hasOwn(supported, provider) || !supported[provider].includes(modelId)) {
    throw Error('Unsupported provider or model');
  }
  const prefix = provider === 'openrouter' ? 'openrouter-' : 'direct-' + provider + '/';
  return Object.freeze({ provider, modelId, alias:prefix + modelId + suffix });
}

export function discovery(routes) {
  return [defaultRoute, ...routes].map(route => ({
    id:route.alias,
    display_name:route === defaultRoute ? 'OpenRouter Free (non-Claude)' : names[route.provider]+' · '+route.modelId,
    type:'model', created_at:'2026-01-01T00:00:00Z'
  }));
}

export function resolveRoute(routes, id) {
  return id === alias ? defaultRoute : routes.find(route => route.alias === id);
}
