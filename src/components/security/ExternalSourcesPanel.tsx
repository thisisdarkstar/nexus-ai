import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Globe, Copy, Check, Star, Search, Terminal } from 'lucide-react';
import {
  bountyDataService,
  type ExternalSourceItem,
  type ExternalSourcesDataset,
} from '../../services/bounty/BountyDataService';
import styles from './KnowledgeBase.module.css';

export default function ExternalSourcesPanel() {
  const [dataset, setDataset] = useState<ExternalSourcesDataset | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('ALL');
  const [selectedId, setSelectedId] = useState<string>('');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    bountyDataService
      .loadExternalSources()
      .then((res) => {
        if (!active) return;
        setDataset(res);
        setLoadError(null);
        if (res.sources.length > 0) {
          setSelectedId((prev) => prev || res.sources[0].id);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load external sources.');
      });
    return () => {
      active = false;
    };
  }, []);

  const allTags = useMemo(() => {
    if (!dataset) return ['ALL'];
    const set = new Set<string>();
    dataset.sources.forEach((s) => s.tags.forEach((t) => set.add(t)));
    return ['ALL', ...Array.from(set).sort()];
  }, [dataset]);

  const filteredSources = useMemo(() => {
    if (!dataset) return [];
    const q = searchQuery.trim().toLowerCase();
    return dataset.sources.filter((src) => {
      if (selectedTag !== 'ALL' && !src.tags.includes(selectedTag)) return false;
      if (!q) return true;
      return (
        src.name.toLowerCase().includes(q) ||
        src.repo.toLowerCase().includes(q) ||
        src.description.toLowerCase().includes(q) ||
        src.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [dataset, searchQuery, selectedTag]);

  const selectedSource: ExternalSourceItem | undefined = useMemo(() => {
    return (
      filteredSources.find((s) => s.id === selectedId) ||
      filteredSources[0] ||
      dataset?.sources[0]
    );
  }, [filteredSources, selectedId, dataset]);

  const handleCopyCommand = (key: string, cmd: string) => {
    void navigator.clipboard.writeText(cmd);
    setCopiedUrl(key);
    setTimeout(() => setCopiedUrl(null), 1500);
  };

  if (loadError) {
    return (
      <div style={{ padding: '1rem', color: '#fca5a5', fontSize: '0.82rem' }}>
        Error loading external payload sources: {loadError}
      </div>
    );
  }

  if (!dataset) {
    return (
      <div style={{ padding: '1rem', color: '#94a3b8', fontSize: '0.82rem' }}>
        Loading 23 curated bug bounty repositories...
      </div>
    );
  }

  return (
    <div className={styles.explorerLayout}>
      {/* Left Panel */}
      <div className={styles.listPanel}>
        <div className={styles.filterRow}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: '9px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#64748b',
              }}
            />
            <input
              className={styles.searchBox}
              style={{ width: '100%', paddingLeft: '28px' }}
              placeholder="Search SecLists, PayloadsAllTheThings, Nuclei..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.28rem', padding: '0 0.75rem 0.65rem' }}>
          {allTags.slice(0, 14).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setSelectedTag(tag)}
              style={{
                fontSize: '0.67rem',
                padding: '2px 7px',
                borderRadius: '4px',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                background: selectedTag === tag ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                color: selectedTag === tag ? '#38bdf8' : '#94a3b8',
                cursor: 'pointer',
              }}
            >
              {tag}
            </button>
          ))}
        </div>

        <div className={styles.entryList}>
          {filteredSources.map((src) => {
            const isActive = selectedSource?.id === src.id;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => setSelectedId(src.id)}
                className={`${styles.entryItem} ${isActive ? styles.activeEntry : ''}`}
                style={{ width: '100%', textAlign: 'left' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.82rem', color: '#f8fafc' }}>{src.name}</span>
                  {typeof src.stars === 'number' && (
                    <span style={{ fontSize: '0.68rem', color: '#fbbf24', display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                      <Star size={10} /> {(src.stars / 1000).toFixed(1)}k
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.7rem', color: '#94a3b8', marginTop: '0.18rem' }}>
                  {src.repo} · {src.category}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Detail Panel */}
      {selectedSource ? (
        <div className={styles.detailPanel}>
          <div className={styles.detailTop}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <Globe size={16} color="#38bdf8" />
                <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#f8fafc' }}>{selectedSource.name}</h3>
                <span style={{ fontSize: '0.73rem', color: '#94a3b8' }}>{selectedSource.repo}</span>
              </div>
              <p style={{ margin: '0.4rem 0 0', fontSize: '0.82rem', color: '#cbd5e1', lineHeight: 1.5 }}>
                {selectedSource.description}
              </p>
            </div>

            {selectedSource.url.startsWith('https://') && (
              <a
                href={selectedSource.url}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.btn}
                style={{ textDecoration: 'none', whiteSpace: 'nowrap' }}
              >
                <ExternalLink size={13} /> Open GitHub
              </a>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.85rem' }}>
            {selectedSource.tags.map((tag) => (
              <span
                key={tag}
                style={{
                  fontSize: '0.7rem',
                  padding: '2px 8px',
                  borderRadius: '999px',
                  background: 'rgba(16, 185, 129, 0.12)',
                  border: '1px solid rgba(16, 185, 129, 0.3)',
                  color: '#34d399',
                }}
              >
                #{tag}
              </span>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Direct Wordlists &amp; Cheat Sheets ({selectedSource.links.length})
            </div>
            {selectedSource.links.map((link, idx) => {
              const targetHref =
                link.raw ||
                link.url ||
                (selectedSource.rawBase && link.path ? `${selectedSource.rawBase}${link.path}` : selectedSource.url);
              const safeHref = targetHref.startsWith('https://') ? targetHref : selectedSource.url;
              const curlCmd = `curl -fsSL "${safeHref}" -o "${(link.path || link.label).split('/').pop() || 'wordlist.txt'}"`;
              const copyKey = `${selectedSource.id}:${idx}`;

              return (
                <div
                  key={copyKey}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.6rem',
                    padding: '0.5rem 0.65rem',
                    borderRadius: '6px',
                    background: 'rgba(15, 23, 42, 0.5)',
                    border: '1px solid rgba(148, 163, 184, 0.14)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#e2e8f0' }}>{link.label}</div>
                    <div style={{ fontSize: '0.7rem', color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {link.path || safeHref}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0 }}>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => handleCopyCommand(copyKey, curlCmd)}
                      title="Copy curl download snippet"
                    >
                      {copiedUrl === copyKey ? (
                        <>
                          <Check size={12} color="#10b981" /> Copied
                        </>
                      ) : (
                        <>
                          <Terminal size={12} /> Copy cURL
                        </>
                      )}
                    </button>
                    {safeHref.startsWith('https://') && (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.btn}
                        style={{ textDecoration: 'none' }}
                      >
                        <Copy size={12} /> Raw
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className={styles.detailPanel}>Select an external repository from the list.</div>
      )}
    </div>
  );
}
