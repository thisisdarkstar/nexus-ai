import { projectLocalStorage } from '../../core/storage/projectStorage';
import { eventBus } from '../../core/bus/EventBus';
import { useState, useMemo, useEffect } from 'react';
import {
  FileCode,
  Copy,
  Check,
  Download,
  Sparkles,
  Layers,
  ShieldCheck,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import { buildNucleiTemplateYaml, validateNucleiYaml } from '../../lib/security/nucleiBuilder';
import CustomSelect from '../common/CustomSelect';
import styles from './NucleiStudio.module.css';

const SEVERITY_OPTIONS = [
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'info', label: 'Info' },
];

const METHOD_OPTIONS = [
  { value: 'GET', label: 'GET' },
  { value: 'POST', label: 'POST' },
  { value: 'PUT', label: 'PUT' },
  { value: 'DELETE', label: 'DELETE' },
  { value: 'PATCH', label: 'PATCH' },
];

interface NucleiStudioProps {
  onSendToAI: (prompt: string) => void;
}

interface NucleiPreset {
  templateId?: string;
  name?: string;
  path?: string;
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'info';
  tags?: string;
  description?: string;
  method?: string;
  matcherWords?: string;
}

const NUCLEI_PRESET_KEY = 'nexus_security_nuclei_preset';

function loadNucleiPreset(): NucleiPreset {
  try {
    const saved = projectLocalStorage.getItem(NUCLEI_PRESET_KEY);
    return saved ? (JSON.parse(saved) as NucleiPreset) : {};
  } catch {
    return {};
  }
}

const SAMPLE_NUCLEI_PRESET: Required<Pick<NucleiPreset, 'templateId' | 'name' | 'path' | 'severity' | 'tags' | 'description' | 'method' | 'matcherWords'>> & {
  author: string;
  headers: string;
  matcherStatus: string;
} = {
  templateId: 'custom-auth-bypass-check',
  name: 'Unauthorized Administrative Endpoint Exposure',
  author: 'bodkin-security',
  severity: 'high',
  tags: 'cve,exposure,auth-bypass,admin',
  description:
    'Detects unauthenticated access to internal administration dashboard and configuration endpoints.',
  method: 'GET',
  path: '{{BaseURL}}/admin/config/settings',
  headers: 'X-Requested-With: XMLHttpRequest\nAccept: application/json',
  matcherStatus: '200',
  matcherWords: '"admin_dashboard", "database_host", "private_key"',
};

export default function NucleiStudio({ onSendToAI }: NucleiStudioProps) {
  // A preset may be published before this lazily mounted module exists, so read the persisted copy on mount.
  const preset = useMemo(() => loadNucleiPreset(), []);
  const [templateId, setTemplateId] = useState(preset.templateId || '');
  const [name, setName] = useState(preset.name || '');
  const [author, setAuthor] = useState('');
  const [severity, setSeverity] = useState<'critical' | 'high' | 'medium' | 'low' | 'info'>(preset.severity || 'medium');
  const [tags, setTags] = useState(preset.tags || '');
  const [description, setDescription] = useState(preset.description || '');

  const [method, setMethod] = useState(preset.method || 'GET');
  const [path, setPath] = useState(preset.path || '');
  const [headers, setHeaders] = useState('');
  const [body, setBody] = useState('');

  const [matcherStatus, setMatcherStatus] = useState('');
  const [matcherWords, setMatcherWords] = useState(preset.matcherWords || '');
  const [matcherCondition, setMatcherCondition] = useState<'and' | 'or'>('or');
  const [extractorRegex, setExtractorRegex] = useState('');
  const [extractorPart, setExtractorPart] = useState<'body' | 'header'>('body');

  const [copied, setCopied] = useState(false);

  const hasTemplateContent = Boolean(
    templateId.trim() || name.trim() || description.trim() || path.trim() || matcherWords.trim() || matcherStatus.trim()
  );

  const handleLoadSample = () => {
    setTemplateId(SAMPLE_NUCLEI_PRESET.templateId);
    setName(SAMPLE_NUCLEI_PRESET.name);
    setAuthor(SAMPLE_NUCLEI_PRESET.author);
    setSeverity(SAMPLE_NUCLEI_PRESET.severity);
    setTags(SAMPLE_NUCLEI_PRESET.tags);
    setDescription(SAMPLE_NUCLEI_PRESET.description);
    setMethod(SAMPLE_NUCLEI_PRESET.method);
    setPath(SAMPLE_NUCLEI_PRESET.path);
    setHeaders(SAMPLE_NUCLEI_PRESET.headers);
    setBody('');
    setMatcherStatus(SAMPLE_NUCLEI_PRESET.matcherStatus);
    setMatcherWords(SAMPLE_NUCLEI_PRESET.matcherWords);
    setMatcherCondition('or');
    setExtractorRegex('');
    setExtractorPart('body');
  };

  const handleClear = () => {
    setTemplateId('');
    setName('');
    setAuthor('');
    setSeverity('medium');
    setTags('');
    setDescription('');
    setMethod('GET');
    setPath('');
    setHeaders('');
    setBody('');
    setMatcherStatus('');
    setMatcherWords('');
    setMatcherCondition('or');
    setExtractorRegex('');
    setExtractorPart('body');
  };

  useEffect(() => {
    return eventBus.subscribe('workbench:load-nuclei', (d) => {
      if (d.templateId) setTemplateId(d.templateId);
      if (d.name) setName(d.name);
      if (d.path) setPath(d.path);
      if (d.severity) setSeverity(d.severity);
      if (d.tags) setTags(d.tags);
      if (d.description) setDescription(d.description);
      if (d.method) setMethod(d.method);
      if (d.matcherWords) setMatcherWords(d.matcherWords);
    });
  }, []);

  const yamlContent = useMemo(
    () =>
      buildNucleiTemplateYaml({
        templateId,
        name,
        author,
        severity,
        description,
        tags,
        method,
        path,
        headers,
        body,
        matcherStatus,
        matcherWords,
        matcherCondition,
        extractorRegex,
        extractorPart,
      }),
    [
      templateId,
      name,
      author,
      severity,
      description,
      tags,
      method,
      path,
      headers,
      body,
      matcherStatus,
      matcherWords,
      matcherCondition,
      extractorRegex,
      extractorPart,
    ]
  );

  const yamlValidation = useMemo(() => validateNucleiYaml(yamlContent), [yamlContent]);

  const handleCopy = () => {
    navigator.clipboard.writeText(yamlContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownload = () => {
    const blob = new Blob([yamlContent], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${templateId}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAIRefine = () => {
    const prompt = `I am developing a ProjectDiscovery Nuclei v3 YAML vulnerability scanner template.
Here is the draft template:

\`\`\`yaml
${yamlContent}
\`\`\`

Please review and enhance this template:
1. Validate Nuclei v3 syntax and matcher conditions.
2. Add precise regex extractors and dynamic DSL matchers if applicable.
3. Suggest evasion payloads or multi-step request chains (e.g. CSRF token extraction before POST).`;
    onSendToAI(prompt);
  };

  return (
    <div className={styles.nucleiContainer}>
      {/* Top Controls */}
      <div className={styles.topBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', fontWeight: 600 }}>
          <FileCode size={15} color="var(--accent-color)" />
          Nuclei v3 YAML Template Builder
        </div>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          <button type="button" className={styles.btn} onClick={handleLoadSample} title="Load sample Nuclei template">
            <RotateCcw size={12} /> Sample Data
          </button>
          <button type="button" className={styles.btn} onClick={handleClear} title="Clear template fields">
            Clear
          </button>
          <button className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleAIRefine} disabled={!hasTemplateContent}>
            <Sparkles size={13} /> Refine with AI
          </button>
        </div>
      </div>

      {/* Editor Grid */}
      <div className={styles.editorGrid}>
        {/* Left: Interactive Form */}
        <div className={styles.formPane}>
          <div className={styles.twoCol}>
            <div className={styles.formGroup}>
              <label className={styles.label}>Template ID</label>
              <input
                className={styles.input}
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Severity</label>
              <CustomSelect
                value={severity}
                onChange={(val) => setSeverity(val as typeof severity)}
                options={SEVERITY_OPTIONS}
              />
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Vulnerability Name</label>
            <input className={styles.input} value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className={styles.twoCol}>
            <div className={styles.formGroup}>
              <label className={styles.label}>Author</label>
              <input className={styles.input} value={author} onChange={(e) => setAuthor(e.target.value)} />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Tags (comma separated)</label>
              <input className={styles.input} value={tags} onChange={(e) => setTags(e.target.value)} />
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Description</label>
            <input
              className={styles.input}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className={styles.twoCol}>
            <div className={styles.formGroup}>
              <label className={styles.label}>HTTP Method</label>
              <CustomSelect
                value={method}
                onChange={setMethod}
                options={METHOD_OPTIONS}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Status Matcher</label>
              <input
                className={styles.input}
                value={matcherStatus}
                onChange={(e) => setMatcherStatus(e.target.value)}
              />
            </div>
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Request Path</label>
            <input className={styles.input} value={path} onChange={(e) => setPath(e.target.value)} />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Request Headers (one Key: Value per line)</label>
            <textarea
              className={styles.input}
              rows={2}
              value={headers}
              onChange={(e) => setHeaders(e.target.value)}
            />
          </div>

          {(method === 'POST' || method === 'PUT' || method === 'PATCH') && (
            <div className={styles.formGroup}>
              <label className={styles.label}>Request Body</label>
              <textarea
                className={styles.input}
                rows={2}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder='{"token":"example"}'
              />
            </div>
          )}

          <div className={styles.twoCol}>
            <div className={styles.formGroup}>
              <label className={styles.label}>Match Words (comma separated)</label>
              <input
                className={styles.input}
                value={matcherWords}
                onChange={(e) => setMatcherWords(e.target.value)}
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Matcher Condition</label>
              <CustomSelect
                value={matcherCondition}
                onChange={(v) => setMatcherCondition(v === 'and' ? 'and' : 'or')}
                options={[
                  { value: 'or', label: 'OR (Any matcher)' },
                  { value: 'and', label: 'AND (All matchers)' },
                ]}
              />
            </div>
          </div>

          <div className={styles.twoCol}>
            <div className={styles.formGroup}>
              <label className={styles.label}>Regex Extractor (optional)</label>
              <input
                className={styles.input}
                value={extractorRegex}
                onChange={(e) => setExtractorRegex(e.target.value)}
                placeholder="token=([a-zA-Z0-9._-]+)"
              />
            </div>
            <div className={styles.formGroup}>
              <label className={styles.label}>Extractor Part</label>
              <CustomSelect
                value={extractorPart}
                onChange={(v) => setExtractorPart(v === 'header' ? 'header' : 'body')}
                options={[
                  { value: 'body', label: 'Response Body' },
                  { value: 'header', label: 'Response Headers' },
                ]}
              />
            </div>
          </div>
        </div>

        {/* Right: Live YAML Preview */}
        <div className={styles.yamlPane}>
          <div className={styles.paneHeader}>
            <span className={styles.paneTitle}>
              <Layers size={14} color="#10b981" /> Live Nuclei YAML
              <span
                style={{
                  marginLeft: '0.45rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.2rem',
                  fontSize: '0.68rem',
                  padding: '0.1rem 0.45rem',
                  borderRadius: '999px',
                  background: yamlValidation.valid ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.16)',
                  color: yamlValidation.valid ? '#34d399' : '#f87171',
                }}
                title={yamlValidation.error || 'Validated with js-yaml AST parser'}
              >
                {yamlValidation.valid ? <ShieldCheck size={11} /> : <AlertTriangle size={11} />}
                {yamlValidation.valid ? 'Valid YAML AST' : 'Invalid YAML'}
              </span>
            </span>
            <div style={{ display: 'flex', gap: '0.3rem' }}>
              <button className={styles.btn} onClick={handleCopy} disabled={!hasTemplateContent}>
                {copied ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={handleDownload}
                disabled={!hasTemplateContent || !yamlValidation.valid}
              >
                <Download size={12} /> Download .yaml
              </button>
            </div>
          </div>

          {hasTemplateContent ? (
            <pre className={styles.yamlBox}>{yamlContent}</pre>
          ) : (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
              <span>Fill template fields or load sample data to generate a Nuclei v3 YAML template.</span>
              <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={handleLoadSample}>
                Load Sample Template
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
