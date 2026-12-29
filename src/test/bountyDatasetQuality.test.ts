import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/bounty/vulnerabilities.json';
import {
  extractCategoryChecklists,
  type VulnerabilitiesDataset,
} from '../services/bounty/BountyDataService';

describe('Bug Bounty Checklist Dataset Quality (v3.0.0)', () => {
  const dataset = rawDataset as unknown as VulnerabilitiesDataset;

  it('has zero empty categories, zero blank titles, zero raw ** headings, and 100% item context', () => {
    expect(dataset.categories.length).toBeGreaterThanOrEqual(58);
    expect(dataset.version).toBe('3.0.0');

    for (const cat of dataset.categories) {
      expect(cat.items?.length || 0, `Category "${cat.id}" is empty`).toBeGreaterThan(0);

      for (const item of cat.items || []) {
        const blocks = item.content || [];
        for (let i = 0; i < blocks.length; i += 1) {
          const b = blocks[i];
          if (b.type === 'checklist') {
            const text = (b.text || '').trim();
            expect(text.length, `Blank checklist row in "${cat.id}"`).toBeGreaterThan(0);
            expect(/\*\*[^*]+\*\*/.test(text), `Raw **bold** in "${cat.id}": ${text}`).toBe(false);

            let j = i + 1;
            let hasCtx = false;
            while (
              j < blocks.length &&
              !['checklist', 'header', 'technique'].includes(blocks[j].type)
            ) {
              const nb = blocks[j];
              if (nb.type === 'text' && (nb.text || '').trim().length >= 20) hasCtx = true;
              if (nb.type === 'code' && (nb.code || '').trim().length >= 5) hasCtx = true;
              j += 1;
            }
            expect(hasCtx, `Missing context in "${cat.id}" -> "${text}"`).toBe(true);
          }
        }
      }

      const extracted = extractCategoryChecklists(cat);
      expect(extracted.length, `No extracted steps for "${cat.id}"`).toBeGreaterThan(0);
    }
  });
});
