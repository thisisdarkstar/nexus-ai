import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import { db } from '../lib/db';
import { storageManager } from '../core/storage/StorageManager';
import { DEFAULT_PROJECT_ID, setActiveProjectId } from '../core/storage/projectStorage';
import { eventBus } from '../core/bus/EventBus';
import { ToastProvider } from '../lib/toast';
import { providerManager } from '../lib/providers/ProviderManager';
import { useChatEngine } from '../hooks/useChatEngine';
import { scanSourceCode } from '../lib/security/sastScanner';
import { resolveVerificationStatus } from '../lib/security/verificationStatus';
import { redactSensitiveContextText, securityFocusStore } from '../lib/security/securityFocusStore';
import {
  buildCopilotWorkflowPrompt,
  securityContextBuilder,
} from '../lib/security/SecurityContextBuilder';
import { workbenchBridge } from '../lib/security/workbenchBridge';
import { generateHTMLReport, generateMarkdownReport } from '../lib/security/reportGenerator';
import HttpStudio from '../components/security/HttpStudio';
import ChecklistTracker from '../components/security/ChecklistTracker';
import ReportStudio from '../components/security/ReportStudio';
import CommandPalette from '../components/CommandPalette';
import type { AIProvider, Settings, VAPTReport, VoiceHook } from '../types';

const noopVoice: VoiceHook = {
  isListening: false,
  isSpeaking: false,
  transcript: '',
  interimTranscript: '',
  isSupported: false,
  availableVoices: [],
  setPreferredVoice: () => {},
  startListening: () => {},
  stopListening: () => {},
  speak: () => {},
  stopSpeaking: () => {},
  toggleListening: () => {},
  isVoiceActive: false,
};

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    provider: 'openai',
    theme: 'dark',
    systemPrompt: 'Base Analyst Prompt',
    openaiBaseUrl: 'http://127.0.0.1:11434/v1',
    openaiApiKey: 'sk-local',
    openaiModel: 'llama3:8b',
    activeEndpointId: 'ollama',
    temperature: 0.4,
    maxTokens: 2048,
    contextWindow: 16384,
    ttsVoice: '',
    ...overrides,
  };
}

describe('Phase 3 Context-Aware Copilot, Epistemic Status & Cross-Module Integration', () => {
  const originalProviders = { ...providerManager.providers };
  const originalProviderId = providerManager.currentProviderId;

  beforeEach(async () => {
    localStorage.clear();
    eventBus.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    securityFocusStore.clearProject(DEFAULT_PROJECT_ID);
    securityFocusStore.clearProject('proj-ctx');
    await db.init();
    await db.clearAll();
    await storageManager.init();
    await storageManager.clearFindings(DEFAULT_PROJECT_ID);
    await storageManager.clearScope(DEFAULT_PROJECT_ID);
    await storageManager.clearChecklists(DEFAULT_PROJECT_ID);
    await storageManager.clearFindings('proj-ctx');
    await storageManager.clearScope('proj-ctx');
    await storageManager.clearChecklists('proj-ctx');
  });

  afterEach(() => {
    providerManager.providers = { ...originalProviders };
    providerManager.currentProviderId = originalProviderId;
    vi.restoreAllMocks();
  });

  it('tags SAST findings as heuristic and renders epistemic verification statuses in MD/HTML reports', () => {
    const sastFindings = scanSourceCode(
      `def run_cmd(host):\n    subprocess.check_output(f"ping {host}", shell=True)`,
      'python'
    );
    expect(sastFindings.length).toBeGreaterThan(0);
    expect(sastFindings[0].verificationStatus).toBe('heuristic');
    expect(sastFindings[0].sourceTool).toBe('SAST Code Auditor');
    expect(resolveVerificationStatus({ sourceTool: 'AI Copilot Draft' })).toBe(
      'ai_hypothesis'
    );

    const sampleReport: VAPTReport = {
      id: 'rep-epistemic',
      title: 'Epistemic Report Test',
      clientName: 'Acme Corp',
      targetScope: 'api.acme.example',
      assessmentType: 'api',
      leadTester: 'Tester',
      startDate: '2026-01-01',
      endDate: '2026-01-02',
      executiveSummary: 'Summary',
      methodology: 'OWASP WSTG',
      status: 'draft',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      findings: [
        sastFindings[0],
        {
          id: 'VER-1',
          title: 'Confirmed BOLA',
          severity: 'high',
          description: 'Confirmed unauthorized record read.',
          remediation: 'Check ownership.',
          status: 'open',
          verificationStatus: 'verified',
          sourceTool: 'HTTP Studio',
        },
      ],
    };

    const md = generateMarkdownReport(sampleReport);
    expect(md).toContain('`HEURISTIC` (Source: SAST Code Auditor)');
    expect(md).toContain('`VERIFIED` (Source: HTTP Studio)');

    const html = generateHTMLReport(sampleReport, 'dark');
    expect(html).toContain('HEURISTIC');
    expect(html).toContain('VERIFIED');
  });

  it('redacts sensitive tokens in securityFocusStore and respects SecurityContextBuilder token budgets', async () => {
    const rawHttpSecret =
      'GET /api/profile HTTP/1.1\nHost: api.client.example\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123\nCookie: session_id=topsecret999\nX-API-Key: super_key';
    const redacted = redactSensitiveContextText(rawHttpSecret);
    expect(redacted).not.toContain('topsecret999');
    expect(redacted).not.toContain('super_key');
    expect(redacted).not.toContain('signature123');
    expect(redacted).toContain('[REDACTED]');

    setActiveProjectId('proj-ctx');
    workbenchBridge.addScopeItems(
      [{ id: 'sc-1', target: 'api.client.example', type: 'api', inScope: true, status: 'in_progress' }],
      'proj-ctx'
    );
    workbenchBridge.addFinding(
      {
        id: 'VER-01',
        title: 'Confirmed SQLi in /orders',
        severity: 'critical',
        cweId: 'CWE-89',
        targetEndpoint: 'https://api.client.example/orders',
        description: 'Union select proven.',
        remediation: 'Use parameterized query.',
        evidenceHashes: ['abc123456789'],
        verificationStatus: 'verified',
        sourceTool: 'HTTP Studio',
      },
      'proj-ctx'
    );
    workbenchBridge.addFinding(
      {
        id: 'AI-01',
        title: 'Possible Rate Limit Bypass',
        severity: 'low',
        description: 'Hypothesized bypass.',
        remediation: 'Verify limiter.',
        verificationStatus: 'ai_hypothesis',
        sourceTool: 'AI Copilot Draft',
      },
      'proj-ctx'
    );

    securityFocusStore.setFocus(
      {
        tab: 'http_studio',
        itemId: 'https://api.client.example/orders',
        itemLabel: 'GET /orders',
        summary: rawHttpSecret,
      },
      'proj-ctx'
    );

    const fullCtx = await securityContextBuilder.buildContextBlock({
      projectId: 'proj-ctx',
      engagementName: 'Client Alpha',
      activeTab: 'http_studio',
      maxTokens: 1200,
    });

    expect(fullCtx.promptBlock).toContain('Client Alpha');
    expect(fullCtx.promptBlock).toContain('api.client.example');
    expect(fullCtx.promptBlock).toContain('1 VERIFIED, 0 REMEDIATED, 1 UNVERIFIED');
    expect(fullCtx.promptBlock).toContain('EPISTEMIC GUARDRAIL');
    expect(fullCtx.promptBlock).toContain('[VERIFIED]');
    expect(fullCtx.promptBlock).toContain('[AI_HYPOTHESIS]');
    expect(fullCtx.promptBlock).not.toContain('topsecret999');
    expect(fullCtx.promptBlock).not.toContain('signature123');

    const tightCtx = await securityContextBuilder.buildContextBlock({
      projectId: 'proj-ctx',
      engagementName: 'Client Alpha',
      activeTab: 'http_studio',
      maxTokens: 350,
    });
    expect(tightCtx.estimatedTokens).toBeLessThanOrEqual(420);

    const execPrompt = buildCopilotWorkflowPrompt('executive_summary', fullCtx.snapshot);
    expect(execPrompt).toContain('Client Alpha');
    expect(execPrompt).toContain('1 verified');
    expect(execPrompt).toContain('1 unverified');
  });

  it('injects live engagement context into useChatEngine system prompt when enabled and skips when disabled', async () => {
    let capturedSystemPrompt: string | null = null;
    const spyProvider: AIProvider = {
      checkAvailability: async () => ({ available: true }),
      streamPrompt: async function* (_msgs, sysPrompt) {
        if (!sysPrompt?.includes('concise chat titles')) {
          capturedSystemPrompt = sysPrompt;
        }
        yield 'Grounded copilot response';
      },
    };
    providerManager.providers = { ...originalProviders, openai: spyProvider };
    providerManager.setProvider('openai');

    setActiveProjectId('proj-ctx');
    workbenchBridge.addScopeItems(
      [{ id: 'sc-eng', target: 'portal.alpha.test', type: 'domain', inScope: true, status: 'in_progress' }],
      'proj-ctx'
    );

    const settings = makeSettings();
    const { result, rerender } = renderHook(
      ({ includeCtx }: { includeCtx: boolean }) =>
        useChatEngine({
          currentChatId: null,
          setCurrentChatId: () => {},
          currentProjectId: 'proj-ctx',
          engagementName: 'Alpha Portal Audit',
          activeSecurityTab: 'scope',
          includeEngagementContext: includeCtx,
          settings,
          reloadChats: async () => {},
          voice: noopVoice,
          setVoiceOverlay: () => {},
          onModelChange: () => {},
        }),
      { initialProps: { includeCtx: true } }
    );

    await act(async () => {
      await result.current.handleSend('What is in my scope?');
    });

    expect(capturedSystemPrompt).toContain('Alpha Portal Audit');
    expect(capturedSystemPrompt).toContain('portal.alpha.test');
    expect(capturedSystemPrompt).toContain('EPISTEMIC GUARDRAIL');

    capturedSystemPrompt = null;
    rerender({ includeCtx: false });
    await act(async () => {
      await result.current.handleSend('Plain prompt without telemetry');
    });
    expect(capturedSystemPrompt).toBe('Base Analyst Prompt');
  });

  it('connects HttpStudio File Finding, ChecklistTracker linked findings, ReportStudio AI Draft, and CommandPalette Arena event', async () => {
    // 1. HttpStudio -> load sample data -> File Finding
    render(
      <ToastProvider>
        <HttpStudio onSendToAI={vi.fn()} />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Sample Data/i }));
    fireEvent.click(screen.getByRole('button', { name: /File Finding/i }));

    await waitFor(async () => {
      const idb = await storageManager.getFindings(DEFAULT_PROJECT_ID);
      expect(idb.some((f) => f.sourceTool === 'HTTP Studio')).toBe(true);
    });

    // 2. Add matching IDOR finding and verify ChecklistTracker displays clickable linked pill
    workbenchBridge.addFinding({
      id: 'BOLA-42',
      title: 'BOLA / IDOR on User Orders',
      severity: 'high',
      cweId: 'CWE-639',
      description: 'Confirmed BOLA.',
      remediation: 'Authorize owner.',
      verificationStatus: 'heuristic',
    });

    render(<ChecklistTracker onSendToAI={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /BOLA-42/i })).toBeTruthy();
    });

    // 3. ReportStudio handles initialCode -> creates AI_HYPOTHESIS draft
    render(
      <ReportStudio
        initialCode="Potential template injection spotted in preview endpoint."
        onSendToAI={vi.fn()}
      />
    );
    await waitFor(() => {
      expect(screen.getAllByText(/AI Copilot Finding Draft/i).length).toBeGreaterThan(0);
    });

    // 4. CommandPalette Arena publishes open-arena cleanly
    const arenaEvents: unknown[] = [];
    const unsubArena = eventBus.subscribe('open-arena', () => arenaEvents.push('arena'));
    render(
      <CommandPalette
        isOpen={true}
        onClose={vi.fn()}
        onNewChat={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenIngest={vi.fn()}
        onToggleTheme={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Dual-Model Comparison Arena'));
    expect(arenaEvents).toEqual(['arena']);
    unsubArena();
  });
});
