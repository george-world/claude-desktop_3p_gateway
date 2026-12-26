const preferenceKey='gateway.language';
export let locale='en';
let dictionaries;

// Compute the UTC boundary from the snapshot, even when the device changes time zones.
export function quotaClock(at,now=Date.now()){
  if(!Number.isFinite(at)||at>now)return null;
  const reset=at-at%86400000+86400000;
  if(now>=reset)return null;
  // Round up so a fraction of a second never displays as an expired quota.
  const seconds=Math.ceil((reset-now)/1000);
  const countdown=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    .map(n=>String(n).padStart(2,'0')).join(':');
  return {reset,countdown};
}

// An explicit selection survives device language changes. All Chinese
// regional variants share the bundled Simplified Chinese dictionary.
export function resolveLanguage(preference,device){
  if(preference==='en'||preference==='zh-CN')return preference;
  return /^zh(?:[-_]|$)/i.test(device)?'zh-CN':'en';
}

// Resolve missing keys individually so a partial translation can still be used.
export function translate(messages,language,key,values={}){
  const template=messages[language]?.[key]??messages.en[key]??key;
  // A replacement callback keeps dollar signs in model names and prices literal.
  return template.replace(/\{(\w+)\}/g,(_,name)=>String(values[name]??''));
}

export function t(key,values){
  return translate(dictionaries,locale,key,values);
}

async function load(language){
  const response=await fetch('/dashboard/locales/'+language+'.json');
  if(!response.ok)throw Error('Missing dashboard locale: '+language);
  return response.json();
}

export async function initLanguage(onChange){
  // English supplies fallback keys. A missing optional translation must
  // still allow the dashboard to initialize and display service controls.
  const [en,zh]=await Promise.all([load('en'),load('zh-CN').catch(()=>null)]);
  dictionaries={en,'zh-CN':zh};
  const select=document.getElementById('language');
  const apply=(preference,initial=false)=>{
    select.value=['en','zh-CN'].includes(preference)?preference:'auto';
    const language=resolveLanguage(select.value,navigator.languages?.[0]||navigator.language);
    const next=dictionaries[language]?language:'en';
    // A preference change can resolve to the same language. Keep the selection
    // without rebuilding all translated controls.
    if(!initial&&locale===next)return;
    locale=next;
    document.documentElement.lang=locale;
    for(const el of document.querySelectorAll('[data-i18n]'))el.textContent=t(el.dataset.i18n);
    for(const attr of ['placeholder','title','aria-label']){
      for(const el of document.querySelectorAll('[data-'+attr+']')){
        el.setAttribute(attr,t(el.getAttribute('data-'+attr)));
      }
    }
    // The initial caller is still setting up handlers. Later changes also need
    // to repaint values generated dynamically by the dashboard.
    if(!initial)onChange();
  };
  let saved;
  try{saved=localStorage.getItem(preferenceKey)}catch{}
  apply(saved,true);
  select.onchange=()=>{
    try{localStorage.setItem(preferenceKey,select.value)}catch{}
    apply(select.value);
  };
  window.addEventListener('languagechange',()=>apply(select.value));
  // Other tabs receive storage events. The originating tab applies its own
  // preference immediately, even when the browser refuses persistence.
  window.addEventListener('storage',event=>{
    if(event.key===preferenceKey)apply(event.newValue);
  });
}
