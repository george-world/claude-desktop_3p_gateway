import { Unsupported, checkedMessage, messageStream, messagesBody } from './messages.mjs';

export const endpoint = 'https://api.deepseek.com/anthropic/v1/messages';
export const models = 'https://api.deepseek.com/models';

export function prepare(input,model,effort='none') {
  if (input.stop_sequences && (!Array.isArray(input.stop_sequences) || input.stop_sequences.length > 16 ||
     input.stop_sequences.some(s=>typeof s!=='string' || !s || Buffer.byteLength(s)>512))) {
    throw new Unsupported('Invalid DeepSeek stop sequences');
  }
  const body=messagesBody(input,model);
  if(effort==='none')return {...body,thinking:{type:'disabled'}};
  if(['tool','any'].includes(input.tool_choice?.type))
    throw new Unsupported('DeepSeek thinking does not support forced client tools');
  return {...body,thinking:{type:'enabled'},output_config:{effort}};
}

export async function adapt(response, request, effort='none') {
  const thinking=effort!=='none';
  if (request.stream) return messageStream(response.body,events=>events,request,thinking);
  return checkedMessage(await response.json(),request,thinking);
}
