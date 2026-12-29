import { projectLocalStorage } from '../../core/storage/projectStorage';
import { resolveVerificationStatus } from '../../lib/security/verificationStatus';
import type { VulnerabilityFinding } from '../../types';

export type LessonsMode = 'off' | 'shadow' | 'inject';

export interface LessonEvidenceRef {
  findingId: string;
  disposition: 'positive' | 'negative';
  recordedAt: number;
  withdrawnAt?: number;
}

export interface EvidenceGatedLesson {
  id: string;
  kind: 'confirmed_pattern' | 'false_positive_caution';
  cue: string;
  action: string;
  categoryKey: string;
  evidence: LessonEvidenceRef[];
  retired: boolean;
  updatedAt: number;
}

const LESSONS_STORAGE_KEY = 'nexus_rsi_lessons_v1';
const LESSONS_MODE_KEY = 'nexus_rsi_lessons_mode_v1';

export function getLessonsMode(): LessonsMode {
  try {
    const raw = window.localStorage.getItem(LESSONS_MODE_KEY);
    if (raw === 'shadow' || raw === 'inject' || raw === 'off') return raw;
  } catch {
    // ignore
  }
  return 'off';
}

export function setLessonsMode(mode: LessonsMode): void {
  try {
    window.localStorage.setItem(LESSONS_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function loadLessons(): EvidenceGatedLesson[] {
  try {
    const raw = projectLocalStorage.getItem(LESSONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EvidenceGatedLesson[]) : [];
  } catch {
    return [];
  }
}

export function saveLessons(lessons: EvidenceGatedLesson[]): void {
  try {
    projectLocalStorage.setItem(LESSONS_STORAGE_KEY, JSON.stringify(lessons));
  } catch {
    // ignore
  }
}

function liveSupportCount(lesson: EvidenceGatedLesson): number {
  return lesson.evidence.filter((e) => e.withdrawnAt === undefined).length;
}

/**
 * Deterministic, evidence-gated lesson extractor modeled on ARTEX `rsi-lessons`.
 * - Idempotent per (lesson, findingId)
 * - Reversing a finding disposition withdraws evidence from the opposite lesson
 * - Retires any lesson whose live evidence support drops to zero
 */
export function extractLessonsFromFindings(
  existing: EvidenceGatedLesson[],
  findings: VulnerabilityFinding[]
): EvidenceGatedLesson[] {
  const byId = new Map<string, EvidenceGatedLesson>(
    existing.map((l) => [l.id, { ...l, evidence: l.evidence.map((e) => ({ ...e })) }])
  );

  for (const f of findings) {
    const status = resolveVerificationStatus(f);
    const disposition: 'positive' | 'negative' | null =
      status === 'verified' || status === 'remediated'
        ? 'positive'
        : status === 'false_positive' || status === 'inconclusive'
        ? 'negative'
        : null;
    if (!disposition) continue;

    const categoryKey = (f.cweId || f.owaspCategory || 'general')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '') || 'general';
    const targetLessonId = `lesson-${disposition}-${categoryKey}`;
    const oppositeLessonId = `lesson-${disposition === 'positive' ? 'negative' : 'positive'}-${categoryKey}`;

    // Withdraw prior support if disposition flipped
    const opposite = byId.get(oppositeLessonId);
    if (opposite) {
      for (const ref of opposite.evidence) {
        if (ref.findingId === f.id && ref.withdrawnAt === undefined) {
          ref.withdrawnAt = Date.now();
        }
      }
      opposite.retired = liveSupportCount(opposite) === 0;
      opposite.updatedAt = Date.now();
    }

    // Create or update lesson for current disposition
    let target = byId.get(targetLessonId);
    if (!target) {
      target = {
        id: targetLessonId,
        kind: disposition === 'positive' ? 'confirmed_pattern' : 'false_positive_caution',
        cue: `${(f.cweId || f.owaspCategory || 'Finding').toUpperCase()} pattern (${categoryKey})`,
        action:
          disposition === 'positive'
            ? `Prioritize evidence-backed verification for ${f.cweId || f.owaspCategory || f.title}.`
            : `Caution: prior ${f.cweId || f.owaspCategory || f.title} signal resolved as ${status}; require strict HTTP proof before filing.`,
        categoryKey,
        evidence: [],
        retired: false,
        updatedAt: Date.now(),
      };
      byId.set(targetLessonId, target);
    }

    const existingRef = target.evidence.find((e) => e.findingId === f.id);
    if (existingRef) {
      existingRef.withdrawnAt = undefined;
      existingRef.recordedAt = Date.now();
    } else {
      target.evidence.push({
        findingId: f.id,
        disposition,
        recordedAt: Date.now(),
      });
    }
    target.retired = liveSupportCount(target) === 0;
    target.updatedAt = Date.now();
  }

  return Array.from(byId.values());
}

export function selectActiveLessons(lessons: EvidenceGatedLesson[], limit = 5): EvidenceGatedLesson[] {
  return lessons
    .filter((l) => !l.retired && liveSupportCount(l) > 0)
    .sort((a, b) => liveSupportCount(b) - liveSupportCount(a) || b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

export function formatLessonsPromptBlock(lessons: EvidenceGatedLesson[]): string {
  const active = selectActiveLessons(lessons);
  if (active.length === 0) return '';
  return [
    '--- Evidence-Gated Lessons (From Closed Findings) ---',
    ...active.map((l) => {
      const support = liveSupportCount(l);
      const tag = l.kind === 'confirmed_pattern' ? 'CONFIRMED' : 'CAUTION';
      return `- [${tag} · ${support} evidence] ${l.cue}: ${l.action}`;
    }),
  ].join('\n');
}
