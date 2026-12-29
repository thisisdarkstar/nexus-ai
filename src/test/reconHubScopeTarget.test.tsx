import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import ReconHub from '../components/security/ReconHub';
import { eventBus } from '../core/bus/EventBus';
import {
  DEFAULT_PROJECT_ID,
  projectLocalStorage,
  setActiveProjectId,
} from '../core/storage/projectStorage';
import { storageManager } from '../core/storage/StorageManager';
import { workbenchBridge } from '../lib/security/workbenchBridge';
import type { ScopeItem } from '../types';

function scopeItem(id: string, target: string, inScope: boolean): ScopeItem {
  return {
    id,
    target,
    type: 'domain',
    inScope,
    techStack: [],
    notes: '',
    status: 'untested',
  };
}

describe('Recon Hub scope target picker', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    eventBus.clear();
    setActiveProjectId(DEFAULT_PROJECT_ID);
    vi.restoreAllMocks();
    vi.spyOn(storageManager, 'getScope').mockResolvedValue([]);
    vi.spyOn(storageManager, 'saveScope').mockResolvedValue(undefined);
  });

  it('starts with an empty attack surface and JS extractor instead of sample data', async () => {
    render(<ReconHub onSendToAI={vi.fn()} />);

    expect(screen.getByText('No recon assets found')).toBeTruthy();
    expect(screen.queryByText(/dev-api\.acmefinance\.com/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /JS Secret Extractor/i }));
    expect(
      ((await screen.findByPlaceholderText(/Paste JavaScript bundle/i)) as HTMLTextAreaElement).value
    ).toBe('');
    expect(screen.getByText(/No secrets or endpoints found in JS source/i)).toBeTruthy();
  });

  it('offers in-scope and out-of-scope targets in a dropdown and applies the selection', async () => {
    projectLocalStorage.setItem(
      'nexus_security_scope',
      JSON.stringify([
        scopeItem('scope-1', '*.example.com', true),
        scopeItem('scope-2', 'out.example.com', false),
      ])
    );
    projectLocalStorage.setItem('nexus_security_recon_target', '*.example.com');

    render(<ReconHub onSendToAI={vi.fn()} />);

    const trigger = screen.getByRole('button', { name: 'Active target domain' });
    expect(within(trigger).getByText('*.example.com')).toBeTruthy();

    fireEvent.click(trigger);

    const inScopeOption = screen.getByRole('option', { name: /\*\.example\.com/ });
    const outScopeOption = screen.getByRole('option', { name: /out\.example\.com/ });
    expect(within(inScopeOption).getByText('In-scope')).toBeTruthy();
    expect(within(outScopeOption).getByText('Out-of-scope')).toBeTruthy();

    fireEvent.click(outScopeOption);

    expect(within(trigger).getByText('out.example.com')).toBeTruthy();
    await waitFor(() => {
      expect(projectLocalStorage.getItem('nexus_security_recon_target')).toBe('out.example.com');
    });
  });

  it('updates available targets when scope items are added elsewhere in the workbench', async () => {
    projectLocalStorage.setItem(
      'nexus_security_scope',
      JSON.stringify([scopeItem('scope-1', 'initial.example.com', true)])
    );
    projectLocalStorage.setItem('nexus_security_recon_target', 'initial.example.com');

    render(<ReconHub onSendToAI={vi.fn()} />);

    act(() => {
      void workbenchBridge.addScopeItems([
        scopeItem('scope-2', 'newly-added.example.com', true),
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Active target domain' }));
    expect(
      await screen.findByRole('option', { name: /newly-added\.example\.com/ })
    ).toBeTruthy();
  });

  it('keeps manual entry as a fallback when no scope targets exist', async () => {
    projectLocalStorage.setItem('nexus_security_recon_target', 'manual.example.com');

    render(<ReconHub onSendToAI={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Active target domain' })).toBeNull();
    const input = screen.getByDisplayValue('manual.example.com');
    fireEvent.change(input, { target: { value: 'typed.example.com' } });

    await waitFor(() => {
      expect(projectLocalStorage.getItem('nexus_security_recon_target')).toBe('typed.example.com');
    });
  });
});
