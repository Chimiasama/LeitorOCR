type TextTask = 'triage' | 'translate' | 'review';

export async function askLocalAi(task: TextTask, source: string, translation = '') {
  const engine = window.leitorocrVision;
  if (!engine?.analyze) throw new Error('A IA local precisa da versão atualizada para Windows.');
  const result = await engine.analyze(task, source, translation);
  // The command-line engine prints its prompt before the response.
  const generation = result.split(/\r?\n\[ Prompt:/u, 1)[0].trimEnd();
  if (!generation.endsWith('}')) throw new Error('A resposta da IA ficou incompleta. Tente um trecho menor.');
  const end = generation.length - 1;
  let response: { text?: unknown; reason?: unknown; mark?: unknown; quote?: unknown } | null = null;
  for (let start = generation.lastIndexOf('{', end); start >= 0; start = start ? generation.lastIndexOf('{', start - 1) : -1) {
    try {
      const value = JSON.parse(generation.slice(start, end + 1));
      if (typeof value.text === 'string' || typeof value.reason === 'string') {
        response = value;
        break;
      }
    } catch {
      // This opening brace was inside a string or a different object.
    }
  }
  const text = typeof response?.text === 'string' ? response.text.trim() : '';
  const reason = typeof response?.reason === 'string' ? response.reason.trim() : '';
  if ((task !== 'triage' && typeof response?.text !== 'string') ||
    (task !== 'translate' && typeof response?.reason !== 'string') ||
    (task === 'triage' && (typeof response?.mark !== 'boolean' || (response.mark && !reason))) ||
    (task === 'translate' && !text) || (task === 'review' && reason && !text)) {
    throw new Error('A IA devolveu uma resposta inválida.');
  }
  return { text, quote: typeof response?.quote === 'string' ? response.quote.trim() : '', reason: task === 'triage' && !response?.mark ? '' : reason };
}
