import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import WorkbenchSidebar from '../components/security/WorkbenchSidebar';
import SecurityCanvas from '../components/security/SecurityCanvas';
import { SECURITY_TABS } from '../lib/security/tabRegistry';

describe('ARTEX-style Left Workbench Sidebar', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('renders all 4 category groups and navigates directly without dropdown/modal', () => {
    const onTabChange = vi.fn();
    render(
      <WorkbenchSidebar
        activeTab="dashboard"
        onSelectTab={onTabChange}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />
    );

    expect(screen.getByText('Assessment & Scope')).toBeTruthy();
    expect(screen.getByText('Web & Exploits')).toBeTruthy();
    expect(screen.getByText('Recon & Automation')).toBeTruthy();
    expect(screen.getByText('Code & Defense')).toBeTruthy();

    for (const tab of SECURITY_TABS) {
      expect(screen.getByRole('button', { name: tab.name })).toBeTruthy();
    }

    expect(
      screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')
    ).toBe('page');

    fireEvent.click(screen.getByRole('button', { name: 'HTTP Studio' }));
    expect(onTabChange).toHaveBeenCalledWith('http_studio');
  });

  it('persists folded groups across remounts and still exposes icons in collapsed rail mode', () => {
    const { unmount } = render(
      <WorkbenchSidebar
        activeTab="dashboard"
        onSelectTab={vi.fn()}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Code & Defense/i }));
    expect(screen.queryByRole('button', { name: 'SAST Audit' })).toBeNull();
    unmount();

    // Remount expanded -> Code & Defense stays folded
    const { rerender } = render(
      <WorkbenchSidebar
        activeTab="dashboard"
        onSelectTab={vi.fn()}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'SAST Audit' })).toBeNull();

    // Switch to collapsed icon rail -> icons from folded groups remain reachable
    rerender(
      <WorkbenchSidebar
        activeTab="dashboard"
        onSelectTab={vi.fn()}
        collapsed={true}
        onToggleCollapsed={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'SAST Audit' })).toBeTruthy();
  });

  it('filters modules by keyword and selects first match on Enter', () => {
    const onTabChange = vi.fn();
    render(
      <WorkbenchSidebar
        activeTab="dashboard"
        onSelectTab={onTabChange}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />
    );

    const search = screen.getByLabelText('Filter security modules');
    fireEvent.change(search, { target: { value: 'jwt' } });
    expect(screen.getByRole('button', { name: 'Decoders' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recon Hub' })).toBeNull();

    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onTabChange).toHaveBeenCalledWith('decoders');
  });

  it('persists SecurityCanvas sidebar collapse toggle and removes the old dropdown trigger', async () => {
    const onTabChange = vi.fn();
    const { unmount } = render(
      <SecurityCanvas activeTab="scope" onTabChange={onTabChange} />
    );

    // Old dropdown launcher must be gone
    expect(screen.queryByLabelText('Select security tool')).toBeNull();

    // Toggle sidebar collapse from the slim header button
    fireEvent.click(screen.getByRole('button', { name: 'Toggle modules sidebar' }));
    expect(window.localStorage.getItem('nexus_workbench_sidebar_collapsed_v1')).toBe('true');

    unmount();

    // Remount honors persisted collapsed state
    render(<SecurityCanvas activeTab="scope" onTabChange={onTabChange} />);
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
  });
});
