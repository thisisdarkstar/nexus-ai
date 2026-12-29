import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  X,
} from 'lucide-react';
import { SECURITY_TABS, type TabCategory } from '../../lib/security/tabRegistry';
import type { SecurityTab } from '../../types';
import styles from './SecurityCanvas.module.css';

export const SIDEBAR_CATEGORIES: Array<{
  id: Exclude<TabCategory, 'all'>;
  label: string;
  shortLabel: string;
}> = [
  { id: 'assess', label: 'Assessment & Scope', shortLabel: 'Assess' },
  { id: 'web', label: 'Web & Exploits', shortLabel: 'Web' },
  { id: 'recon', label: 'Recon & Automation', shortLabel: 'Recon' },
  { id: 'defense', label: 'Code & Defense', shortLabel: 'Defense' },
];

const CLOSED_GROUPS_KEY = 'nexus_workbench_sidebar_closed_groups_v1';

function loadClosedGroups(): Set<string> {
  try {
    const raw = window.localStorage.getItem(CLOSED_GROUPS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

function persistClosedGroups(next: Set<string>): void {
  try {
    window.localStorage.setItem(CLOSED_GROUPS_KEY, JSON.stringify(Array.from(next)));
  } catch {
    // ignore storage errors
  }
}

interface WorkbenchSidebarProps {
  activeTab: SecurityTab;
  onSelectTab: (tab: SecurityTab) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export default function WorkbenchSidebar({
  activeTab,
  onSelectTab,
  collapsed,
  onToggleCollapsed,
  mobileOpen = false,
  onCloseMobile,
}: WorkbenchSidebarProps) {
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => loadClosedGroups());
  const [filterQuery, setFilterQuery] = useState('');

  // On mobile drawer overlay, always render full labels regardless of desktop rail state.
  const iconsOnly = collapsed && !mobileOpen;

  const toggleGroup = (id: string) => {
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      persistClosedGroups(next);
      return next;
    });
  };

  const filteredTabs = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return SECURITY_TABS;
    return SECURITY_TABS.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.tooltip.toLowerCase().includes(q) ||
        t.keywords.some((k) => k.toLowerCase().includes(q))
    );
  }, [filterQuery]);

  const handleSelect = (tab: SecurityTab) => {
    onSelectTab(tab);
    onCloseMobile?.();
  };

  const asideClasses = [
    styles.navSidebar,
    iconsOnly ? styles.navSidebarCollapsed : '',
    mobileOpen ? styles.navSidebarMobileOpen : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <aside className={asideClasses} aria-label="Security modules navigation">
      {/* Quick Search (expanded mode) */}
      {!iconsOnly && (
        <div className={styles.sidebarSearchWrap}>
          <Search size={13} className={styles.sidebarSearchIcon} />
          <input
            type="text"
            className={styles.sidebarSearchInput}
            placeholder="Filter modules..."
            aria-label="Filter security modules"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFilterQuery('');
              if (e.key === 'Enter' && filteredTabs.length > 0) {
                handleSelect(filteredTabs[0].id);
              }
            }}
          />
          {filterQuery && (
            <button
              type="button"
              className={styles.sidebarSearchClear}
              onClick={() => setFilterQuery('')}
              aria-label="Clear module filter"
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}

      {/* Scrollable Grouped Module List */}
      <nav className={styles.sidebarNavScroll}>
        {filteredTabs.length === 0 ? (
          <div className={styles.sidebarEmpty}>No modules match &ldquo;{filterQuery}&rdquo;</div>
        ) : (
          SIDEBAR_CATEGORIES.map((group) => {
            const items = filteredTabs.filter((t) => t.category === group.id);
            if (items.length === 0) return null;
            const isOpen = iconsOnly || Boolean(filterQuery.trim()) || !closedGroups.has(group.id);
            const hasActiveChild = items.some((t) => t.id === activeTab);

            return (
              <div key={group.id} className={styles.sidebarGroup}>
                {!iconsOnly ? (
                  <button
                    type="button"
                    className={`${styles.sidebarGroupHeader} ${hasActiveChild ? styles.sidebarGroupHeaderActive : ''}`}
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={isOpen}
                  >
                    <span className={styles.sidebarGroupLabel}>{group.label}</span>
                    {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                ) : (
                  <div className={styles.sidebarGroupDivider} title={group.label} />
                )}

                {isOpen && (
                  <ul className={styles.sidebarMenu}>
                    {items.map((tab) => {
                      const Icon = tab.icon;
                      const isActive = activeTab === tab.id;
                      return (
                        <li key={tab.id}>
                          <button
                            type="button"
                            className={`${styles.sidebarItem} ${isActive ? styles.sidebarItemActive : ''} ${isActive ? styles[`active_${tab.category}`] : ''}`}
                            onClick={() => handleSelect(tab.id)}
                            title={tab.tooltip}
                            aria-label={tab.name}
                            aria-current={isActive ? 'page' : undefined}
                          >
                            <span
                              className={`${styles.sidebarItemIcon} ${isActive ? styles[`icon_${tab.category}`] : ''}`}
                            >
                              <Icon size={15} />
                            </span>
                            {!iconsOnly && (
                              <span className={styles.sidebarItemLabel}>{tab.name}</span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </nav>

      {/* Footer Collapse Control */}
      <div className={styles.sidebarFooter}>
        {mobileOpen ? (
          <button
            type="button"
            className={styles.sidebarCollapseBtn}
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
          >
            <X size={14} />
            <span>Close Menu</span>
          </button>
        ) : (
          <button
            type="button"
            className={styles.sidebarCollapseBtn}
            onClick={onToggleCollapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar to icons'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            {!collapsed && <span>Collapse</span>}
          </button>
        )}
      </div>
    </aside>
  );
}
