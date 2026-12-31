import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { effortOptions } from './effort.mjs';

// Provider directories report IDs, not endpoint capabilities. Exclude known
// specialized models and require a current catalog match when adding a route.
export function directModel(provider,id) {
  if (typeof id !== 'string' || id.length>128 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) ||
      /(?:^|-)(?:sk|audio|image|realtime|transcribe|tts|embedding|moderation|search|instruct|deep-research|vision|video)(?:-|$)/.test(id)) return false;
  if (provider==='openai') return /^(?:gpt-\d|o\d)/.test(id);
  return provider==='deepseek' && id.startsWith('deepseek-');
}
const names = { openrouter:'OpenRouter', openai:'OpenAI', deepseek:'DeepSeek' };
export const definitions=['claude-sonnet-4-5','claude-sonnet-4-6','claude-sonnet-5','claude-sonnet-5-6',
  'claude-opus-4-5','claude-opus-4-6','claude-opus-5','claude-opus-5-5','claude-opus-5-6',
  'claude-haiku-4-5','claude-haiku-5-5','claude-fable-5-2'];
const suffix = '/'+definitions[0];
export const alias = 'openrouter-free' + suffix;
export const free = 'openrouter/free';
const defaultRoute = Object.freeze({ provider:'openrouter', modelId:free, alias });

// OpenRouter IDs also become public price lookup paths. Exclude router aliases and credentials.
export function concreteModel(id) {
  return typeof id === 'string' && id.length <= 200 && !/sk-or-|(?:^|\/)sk-|^openrouter(?:-free)?\//i.test(id)
    && /^[a-z0-9][\w.-]*\/[a-z0-9][\w.+-]*(?::free)?$/i.test(id);
}

export function bind(provider, modelId) {
  if (provider === 'openrouter' ? !concreteModel(modelId) : !directModel(provider,modelId)) {
    throw Error('Unsupported provider or model');
  }
  // Desktop 20.10192 filters nested provider/model paths. Keep the billing
  // channel and model visible in display_name, independent of the stable ID.
  const id = createHash('sha256').update(provider+':'+modelId).digest('hex').slice(0,32);
  return Object.freeze({ provider, modelId, alias:'gateway-' + id + suffix });
}

export function ordered(routes, freeIndex=0) {
  return routes.toSpliced(freeIndex,0,defaultRoute);
}

// The first discovered model is the Desktop default. A move must never
// cross that boundary. Only the separate, confirmed default action can.
export function editOrder(rows,action,provider,id) {
  const index=rows.findIndex(r=>r.provider===provider&&r.modelId===id);
  if(index<=0)return;
  const row=rows[index];
  if(action==='remove')return row===defaultRoute?undefined:rows.toSpliced(index,1);
  if(!['default','up','down'].includes(action))return;
  const to=action==='default'?0:action==='up'?index-1:index+1;
  if((to===0&&action!=='default')||to>=rows.length)return;
  return rows.toSpliced(index,1).toSpliced(to,0,row);
}

// Route identities never depend on a presentation choice. Keep older advertised
// IDs valid only for the same saved route, never for an arbitrary model suffix.
function desktopId(route,definition) {
  return route.alias.slice(0,-suffix.length)+'/'+definition;
}

export function desktopItems(routes,{freeIndex,profiles={},efforts={}}={}) {
  return ordered(routes,freeIndex).map(route=>{
    const definition=profiles[route.alias]?.[0]??definitions[0];
    const options=effortOptions(route);
    return {...route,definition,alias:desktopId(route,definition),
      effort:efforts[route.alias]??options[0],effortOptions:options};
  });
}

function displayName(route) {
  return route.modelId===free ? 'OpenRouter Free (non-Claude)' : names[route.provider]+' · '+route.modelId;
}

// Desktop only reads behavesAs from its explicit list. Keep the exact
// discovery ID so an existing chat continues to reach the same provider.
export function desktopModels(routes,picker) {
  return desktopItems(routes,picker).map(route=>({
    name:route.alias,labelOverride:displayName(route),behavesAs:route.definition
  }));
}

// Reconstruct even removed routes from their labels. A user-supplied label,
// extra field (e.g. maxEffort), unknown ID or duplicate is not ours to edit.
export function managedModels(list) {
  if(list===undefined)return true;
  if(!Array.isArray(list))return false;
  const seen=new Set();
  for(const item of list){
    const definition=item?.behavesAs;
    if(!definitions.includes(definition)||typeof item.labelOverride!=='string')return false;
    let route=defaultRoute;
    if(item.labelOverride!==displayName(defaultRoute)){
      const [label,id]=item.labelOverride.split(' · ');
      const provider=Object.keys(names).find(key=>names[key]===label);
      try{route=bind(provider,id)}catch{return false}
    }
    if(seen.has(route.alias)||!isDeepStrictEqual(item,{
      name:desktopId(route,definition),labelOverride:displayName(route),behavesAs:definition
    }))return false;
    seen.add(route.alias);
  }
  return !list.length||seen.has(alias);
}

export function discovery(routes,picker) {
  return desktopItems(routes,picker).map(route => ({
    id:route.alias,
    display_name:displayName(route),
    type:'model', created_at:'2026-01-01T00:00:00Z'
  }));
}

export function resolveRoute(routes, id, profiles) {
  if (id === alias) return defaultRoute;
  // A chat opened before migration can still use its exact OpenRouter binding.
  return [defaultRoute,...routes].find(route => route.alias === id ||
    profiles?.[route.alias]?.some(definition=>desktopId(route,definition)===id) ||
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
  const layout=Array.isArray(ids)?{}:ids;
  if(layout?.version===1)ids=layout.ids;
  if (!Array.isArray(ids) || !ids.every(concreteModel) || new Set(ids).size!==ids.length)
    throw Error('Invalid local model list');
  const picker={file,ids};
  return withLayout(picker,layout);
}

export function entries(picker) {
  return picker.routes ?? picker.ids.map(id => bind('openrouter',id));
}

// Only a matching explicit default may displace Free in a saved menu.
function withLayout(picker,{freeIndex,defaultAlias,profiles,efforts}) {
  if(efforts!==undefined){
    const choices=new Map(ordered(entries(picker)).map(route=>[route.alias,effortOptions(route)]));
    if(!efforts||typeof efforts!=='object'||Array.isArray(efforts)||
      Object.entries(efforts).some(([id,value])=>!choices.get(id)?.includes(value)))throw Error('Invalid reasoning effort');
    picker.efforts=efforts;
  }
  if(profiles!==undefined){
    const aliases=new Set(ordered(entries(picker)).map(r=>r.alias));
    if(!profiles||typeof profiles!=='object'||Array.isArray(profiles)||
      Object.entries(profiles).some(([id,list])=>!aliases.has(id)||!Array.isArray(list)||!list.length||
        list.some(key=>!definitions.includes(key))||new Set(list).size!==list.length))throw Error('Invalid Desktop definition');
    picker.profiles=profiles;
  }
  if(freeIndex===undefined&&defaultAlias===undefined)return picker;
  const routes=entries(picker);
  if(!Number.isInteger(freeIndex)||freeIndex<1||freeIndex>routes.length||routes[0].alias!==defaultAlias)
    throw Error('Invalid default model');
  return {...picker,freeIndex,defaultAlias};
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
    return withLayout({ file, routes:validate(config.routes) },config);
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

// Import the legacy menu once. Keep the source file available for rollback.
export async function initializeRoutes(dir = configDir) {
  const picker = await loadRoutes(dir);
  if (picker.error) throw Error('Invalid routes.local.json. Restore it before setup.');
  if (picker.routes) return false;
  const routes = validate(entries(picker));
  // The first writer wins. Subsequent edits use atomic replacement.
  const {freeIndex,defaultAlias,profiles,efforts}=picker;
  await writeFile(new URL('routes.local.json',dir),JSON.stringify({version:1,routes,freeIndex,defaultAlias,profiles,efforts})+'\n',{flag:'wx',mode:0o600});
  return true;
}

// Validate the complete layout before publishing it. Update the in-memory
// picker only after the corresponding file write succeeds.
export async function saveRoutes(picker, next, freeIndex=0, profiles=picker.profiles, efforts=picker.efforts) {
  if (picker.error) throw Error('Invalid routes');
  const routes = validate(next);
  const layout=freeIndex?{freeIndex,defaultAlias:routes[0]?.alias}:{};
  if(profiles&&Object.keys(profiles).length)layout.profiles=profiles;
  if(efforts&&Object.keys(efforts).length)layout.efforts=efforts;
  withLayout({routes},layout);
  if (picker.routes) {
    if (picker.file) await publish(picker.file,{version:1,routes,...layout});
    picker.routes = routes;
  } else {
    if (routes.some(r=>r.provider !== 'openrouter')) throw Error('Legacy mode');
    const ids = routes.map(r=>r.modelId);
    if (picker.file) await publish(picker.file,freeIndex||layout.profiles||layout.efforts?{version:1,ids,...layout}:ids);
    picker.ids = ids;
  }
  picker.freeIndex=layout.freeIndex;
  picker.defaultAlias=layout.defaultAlias;
  picker.profiles=layout.profiles;
  picker.efforts=layout.efforts;
}
