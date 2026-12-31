export const levels=['low','medium','high','xhigh','max'];

// The first option preserves the behavior of an unmodified installation.
// This controls reasoning only, never admission to the provider catalog.
export function effortOptions({provider,modelId}){
  if(provider==='openrouter')return ['default','desktop','none',...levels];
  if(provider==='deepseek')return ['none','desktop','low','high','max'];
  if(/-luna(?:-|$)/.test(modelId))return ['none','desktop',...levels];
  if(/^gpt-6(?:[.-]|$)/.test(modelId))return ['default','desktop',...levels];
  if(/^(?:gpt-5(?:[.-]|$)|o\d)/.test(modelId))return ['default','desktop','low','medium','high'];
  return ['default'];
}

export function requestEffort(route,setting,input){
  const options=effortOptions(route);
  const fallback=options[0];
  // Desktop probes selection with a one-token request. Do not spend a
  // conversation's reasoning budget on that probe or retry it.
  if(!setting||input.max_tokens===1)return fallback;
  if(setting!=='desktop')return setting;
  const requested=input.output_config?.effort;
  if(input.thinking?.type==='disabled'||requested==='none'){
    return options.includes('none')?'none':fallback;
  }
  if(requested===undefined)return fallback;
  if(route.provider==='deepseek'&&(requested==='medium'||requested==='xhigh'))return 'high';
  if(levels.includes(requested)&&options.includes(requested))return requested;
}
