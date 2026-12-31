import { Unsupported, checkedMessage, messageStream, messagesBody } from './messages.mjs';

export const endpoint = 'https://api.deepseek.com/anthropic/v1/messages';
export const models = 'https://api.deepseek.com/models';

export function prepare(input,model) {
  if (input.stop_sequences && (!Array.isArray(input.stop_sequences) || input.stop_sequences.length > 16 ||
     input.stop_sequences.some(s=>typeof s!=='string' || !s || Buffer.byteLength(s)>512))) {
    throw new Unsupported('Invalid DeepSeek stop sequences');
  }
  return {...messagesBody(input,model),thinking:{type:'disabled'}};
}

export async function adapt(response, request) {
  if (request.stream) return messageStream(response.body, events=>events,request);
  return checkedMessage(await response.json(),request);
}
