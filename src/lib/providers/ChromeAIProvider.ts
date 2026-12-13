import { estimateTokens } from '../tokens';
import type { AIProvider, Message } from '../../types';

export class ChromeAIProvider implements AIProvider {
  session: ChromeAISession | null = null;

  destroySession(): void {
    try {
      this.session?.destroy?.();
    } catch {
      // ignore session cleanup error
    }
    this.session = null;
  }

  async checkAvailability(): Promise<{ available: boolean; reason?: string }> {
    const lm = window.ai?.languageModel || window.LanguageModel;
    if (!lm && !window.ai?.canCreateTextSession) {
      return { available: false, reason: 'API not found. Enable flags.' };
    }
    try {
      if (lm) {
        const rawCaps = lm.availability ? await lm.availability() : await lm.capabilities!();
        const available =
          typeof rawCaps === 'string'
            ? rawCaps
            : (rawCaps as { available?: string }).available || String(rawCaps);
        if (available === 'readily' || available === 'available') {
          return { available: true };
        }
        return { available: false, reason: `Status: ${available}` };
      } else {
        const caps = await window.ai!.canCreateTextSession!();
        if (caps === 'readily' || caps === 'available') {
          return { available: true };
        }
        return { available: false, reason: `Status: ${caps}` };
      }
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : String(e) };
    }
  }

  async initialize(temperature?: number): Promise<void> {
    this.destroySession();
    const lm = window.ai?.languageModel || window.LanguageModel;
    if (lm?.create) {
      const opts: { temperature?: number } = {};
      if (temperature !== undefined) opts.temperature = temperature;
      this.session = await lm.create(Object.keys(opts).length ? opts : undefined);
    } else if (window.ai?.canCreateTextSession && window.ai?.createTextSession) {
      this.session = await window.ai.createTextSession!();
    }
  }

  async *streamPrompt(
    messages: Message[],
    systemPrompt: string | null = null,
    signal: AbortSignal | null = null,
    options: { temperature?: number; maxTokens?: number; contextWindow?: number } = {}
  ): AsyncGenerator<string> {
    await this.initialize(options.temperature);

    const effectiveContextWindow = options.contextWindow || 4096;
    const maxOutputTokens = options.maxTokens || 1024;
    const promptBudget = Math.max(
      512,
      effectiveContextWindow - Math.min(maxOutputTokens, Math.floor(effectiveContextWindow / 2))
    );
    const systemLine =
      systemPrompt && systemPrompt.trim() !== '' ? `System: ${systemPrompt}\n` : '';
    let remaining = promptBudget - estimateTokens(systemLine);

    const selectedLines: string[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      const line = `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}\n`;
      const tokens = estimateTokens(line);
      if (selectedLines.length === 0 || remaining >= tokens) {
        selectedLines.unshift(line);
        remaining -= tokens;
      } else {
        break;
      }
    }

    const promptText = `${systemLine}${selectedLines.join('')}Assistant:`;
    const opts = signal ? { signal } : undefined;

    try {
      if (this.session?.promptStreaming) {
        const stream = this.session.promptStreaming(promptText, opts);
        let currentText = '';

        for await (const chunk of stream) {
          if (currentText.length > 0 && chunk.startsWith(currentText)) {
            yield chunk.substring(currentText.length);
            currentText = chunk;
          } else {
            yield chunk;
            currentText += chunk;
          }
        }
      } else if (this.session?.prompt) {
        const response = await this.session.prompt(promptText, opts);
        yield response;
      }
    } finally {
      this.destroySession();
    }
  }
}
