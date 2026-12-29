import { dump as dumpYaml, load as loadYaml } from 'js-yaml';

export interface NucleiTemplateConfig {
  templateId: string;
  name: string;
  author: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  description: string;
  tags: string;
  method: string;
  path: string;
  headers: string;
  body: string;
  matcherStatus: string;
  matcherWords: string;
  matcherCondition: 'and' | 'or';
  extractorRegex?: string;
  extractorPart?: 'body' | 'header';
}

function normalizeTemplateId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'custom-nuclei-template';
}

function normalizePath(rawPath: string): string {
  const firstLine = rawPath.split(/\r?\n/)[0].trim();
  if (!firstLine) return '/';
  const stripped = firstLine.replace('{{BaseURL}}', '').trim();
  if (!stripped) return '/';
  return stripped.startsWith('/') ? stripped : `/${stripped}`;
}

function normalizeHeaderLines(rawHeaders: string): string[] {
  return rawHeaders
    .split(/\r?\n/)
    .map((line) => line.replace(/[\r\n]/g, '').trim())
    .filter((line) => line.includes(':'));
}

/**
 * Generates a Nuclei v3 YAML template using safe AST serialization (js-yaml)
 * so user-controlled descriptions, headers, or matcher strings cannot inject
 * arbitrary YAML keys (`SEC-07` remediation).
 */
export function buildNucleiTemplateYaml(config: NucleiTemplateConfig): string {
  const cleanId = normalizeTemplateId(config.templateId);
  const cleanMethod = (config.method || 'GET').replace(/[^A-Z]/gi, '').toUpperCase() || 'GET';
  const reqPath = normalizePath(config.path);

  const headerLines = normalizeHeaderLines(config.headers);
  const requestLines = [`${cleanMethod} ${reqPath} HTTP/1.1`, 'Host: {{Hostname}}', ...headerLines];
  const cleanBody = config.body ? config.body.trim() : '';
  const rawHttpRequest = cleanBody
    ? `${requestLines.join('\n')}\n\n${cleanBody}\n`
    : `${requestLines.join('\n')}\n`;

  const statusList = config.matcherStatus
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 100 && n <= 599);

  const wordsList = config.matcherWords
    .split(',')
    .map((w) => w.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);

  const matchers: Array<Record<string, unknown>> = [];
  if (statusList.length > 0) {
    matchers.push({ type: 'status', status: statusList });
  }
  if (wordsList.length > 0) {
    matchers.push({
      type: 'word',
      words: wordsList,
      condition: config.matcherCondition,
      part: 'body',
    });
  }

  const cleanTags = config.tags
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .join(',');

  const httpBlock: Record<string, unknown> = {
    raw: [rawHttpRequest],
    'matchers-condition': config.matcherCondition,
    matchers,
  };

  if (config.extractorRegex && config.extractorRegex.trim()) {
    httpBlock.extractors = [
      {
        type: 'regex',
        part: config.extractorPart || 'body',
        regex: [config.extractorRegex.trim()],
      },
    ];
  }

  const templateObj = {
    id: cleanId,
    info: {
      name: config.name.replace(/[\r\n]+/g, ' ').trim() || cleanId,
      author: config.author.replace(/[\r\n]+/g, ' ').trim() || 'bodkin-security',
      severity: config.severity,
      description: config.description.replace(/[\r\n]+/g, ' ').trim(),
      tags: cleanTags || 'custom',
    },
    http: [httpBlock],
  };

  return dumpYaml(templateObj, {
    noRefs: true,
    lineWidth: -1,
  });
}

/**
 * Validates that rendered Nuclei YAML parses cleanly back to a valid object
 * containing `id`, `info`, and `http`.
 */
export function validateNucleiYaml(yamlText: string): { valid: boolean; error?: string } {
  try {
    const parsed = loadYaml(yamlText);
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, error: 'Template must parse to a YAML mapping object.' };
    }
    const doc = parsed as Record<string, unknown>;
    if (typeof doc.id !== 'string' || !doc.id.trim()) {
      return { valid: false, error: 'Missing required string field: id.' };
    }
    if (!doc.info || typeof doc.info !== 'object') {
      return { valid: false, error: 'Missing required mapping field: info.' };
    }
    if (!Array.isArray(doc.http) || doc.http.length === 0) {
      return { valid: false, error: 'Template requires at least one http request block.' };
    }
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid YAML syntax.',
    };
  }
}
