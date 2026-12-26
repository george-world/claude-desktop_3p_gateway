const preferenceKey='gateway.language';
export let locale='en';
let dictionaries;

// Compute the UTC boundary from the snapshot, even when the device changes time zones.
export function quotaClock(at,now=Date.now()){
  if(!Number.isFinite(at)||at>now)return null;
  const reset=at-at%86400000+86400000;
  if(now>=reset)return null;
  const seconds=Math.ceil((reset-now)/1000);
  const countdown=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    .map(n=>String(n).padStart(2,'0')).join(':');
  return {reset,countdown};
}

export function resolveLanguage(preference,device){
  if(preference==='en'||preference==='zh-CN')return preference;
  return /^zh(?:[-_]|$)/i.test(device)?'zh-CN':'en';
}

export function translate(messages,language,key,values={}){
  const template=messages[language]?.[key]??messages.en[key]??key;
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
  const [en,zh]=await Promise.all([load('en'),load('zh-CN').catch(()=>null)]);
  dictionaries={en,'zh-CN':zh};
  const select=document.getElementById('language');
  const apply=(preference,initial=false)=>{
    select.value=['en','zh-CN'].includes(preference)?preference:'auto';
    const language=resolveLanguage(select.value,navigator.languages?.[0]||navigator.language);
    const next=dictionaries[language]?language:'en';
    if(!initial&&locale===next)return;
    locale=next;
    document.documentElement.lang=locale;
    for(const el of document.querySelectorAll('[data-i18n]'))el.textContent=t(el.dataset.i18n);
    for(const attr of ['placeholder','title','aria-label']){
      for(const el of document.querySelectorAll('[data-'+attr+']')){
        el.setAttribute(attr,t(el.getAttribute('data-'+attr)));
      }
    }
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
  window.addEventListener('storage',event=>{
    if(event.key===preferenceKey)apply(event.newValue);
  });
}
