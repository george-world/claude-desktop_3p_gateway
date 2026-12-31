import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';

// Only expose direct models with a supported protocol and tool contract.
export const lunaModels = ['gpt-6-luna', 'gpt-5.6-luna'];
export const supported = {
  openai: lunaModels,
  deepseek: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash']
};
// Keep existing aliases readable and removable. Only the provider catalog
// authorizes new additions, so a saved model can never become its successor.
const savedOpenAI = ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4.1-nano'];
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
  const legacy = provider === 'openai' && savedOpenAI.includes(modelId);
  if (provider === 'openrouter' ? !concreteModel(modelId) :
      typeof provider !== 'string' || !Object.hasOwn(supported, provider) || (!legacy && !supported[provider].includes(modelId))) {
    throw Error('Unsupported provider or model');
  }
  // Desktop 20.10192 filters nested provider/model paths. Keep the billing
  // channel and model visible in display_name, independent of the stable ID.
  const id = createHash('sha256').update(provider+':'+modelId).digest('hex').slice(0,32);
  return Object.freeze({ provider, modelId, alias:'gateway-' + id + suffix });
}

export function discovery(routes) {
  return [defaultRoute, ...routes].map(route => ({
    id:route.alias,
    display_name:route === defaultRoute ? 'OpenRouter Free (non-Claude)' : names[route.provider]+' · '+route.modelId,
    type:'model', created_at:'2026-01-01T00:00:00Z'
  }));
}

export function resolveRoute(routes, id) {
  if (id === alias) return defaultRoute;
  // A chat opened before migration can still use its exact OpenRouter binding.
  return routes.find(route => route.alias === id ||
    (route.provider==='openrouter' && id==='openrouter-'+route.modelId+suffix));
}

export const configDir = new URL('../config/',import.meta.url);

export async function loadPicker(file) {
  let ids = [];
  try { ids = JSON.parse(await readFile(file,'utf8')); }
  catch (error) {
    // JSON.parse diagnostics can include the original file contents.
    if (error instanceof SyntaxError) throw Error('Invalid local model list');
    if (error.code !== 'ENOENT') throw error;
  }
  if (!Array.isArray(ids) || !ids.every(concreteModel) || new Set(ids).size!==ids.length)
    throw Error('Invalid local model list');
  return { file, ids };
}

export function entries(picker) {
  return picker.routes ?? picker.ids.map(id => bind('openrouter',id));
}

function validate(rows) {
  const aliases = new Set();
  return rows.map(({provider,modelId,alias}) => {
    const route = bind(provider,modelId);
    if (alias !== route.alias || aliases.has(alias)) throw Error('Invalid alias');
    aliases.add(alias);
    return route;
  });
}

// A malformed multi-provider file must never reactivate the legacy bearer passthrough.
export async function loadRoutes(dir = configDir) {
  const file = new URL('routes.local.json',dir);
  try {
    const config = JSON.parse(await readFile(file,'utf8'));
    if (config.version !== 1) throw Error('Unknown schema');
    return { file, routes:validate(config.routes) };
  } catch (error) {
    if (error.code === 'ENOENT') return loadPicker(new URL('models.local.json',dir));
    return { file, routes:[], error:'invalidRoutes' };
  }
}

async function publish(file, data) {
  const temp = new URL(file.href+'.'+randomUUID()+'.tmp');
  try {
    await writeFile(temp, JSON.stringify(data)+'\n', {flag:'wx',mode:0o600});
    await rename(temp,file);
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temp).catch(()=>{});
    throw error;
  }
}

export async function initializeRoutes(dir = configDir) {
  const picker = await loadRoutes(dir);
  if (picker.error) throw Error('Invalid routes.local.json. Restore it before setup.');
  if (picker.routes) return false;
  const routes = validate(entries(picker));
  // The first writer wins. Subsequent edits use atomic replacement.
  await writeFile(new URL('routes.local.json',dir),JSON.stringify({version:1,routes})+'\n',{flag:'wx',mode:0o600});
  return true;
}

export async function saveRoutes(picker, next) {
  if (picker.error) throw Error('Invalid routes');
  const routes = validate(next);
  if (picker.routes) {
    if (picker.file) await publish(picker.file,{version:1,routes});
    picker.routes = routes;
  } else {
    if (routes.some(r=>r.provider !== 'openrouter')) throw Error('Legacy mode');
    const ids = routes.map(r=>r.modelId);
    if (picker.file) await publish(picker.file,ids);
    picker.ids = ids;
  }
}
