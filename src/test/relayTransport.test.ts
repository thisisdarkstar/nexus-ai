import { describe, expect, it } from 'vitest';
import { encodeRelayTarget, toTransportBaseUrl } from '../lib/providers/OpenAIProvider';

describe('dev relay transport', () => {
  it('leaves Base URLs untouched during tests (no rewriting in unit tests)', () => {
    expect(toTransportBaseUrl('https://qwen.example.com/v1/')).toBe('https://qwen.example.com/v1');
    expect(toTransportBaseUrl('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1');
  });

  it('encodes relay targets as unpadded base64url', () => {
    const target = 'https://qwen.example.com/v1';
    const encoded = encodeRelayTarget(target);
    expect(encoded).not.toMatch(/[+/=]/);

    const decoded = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    expect(decoded).toBe(target);
  });
});
