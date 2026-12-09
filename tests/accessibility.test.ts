import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Accessibility (WCAG 2.1 AA) Audit Suite', () => {
  const tsxFiles = collectTsxFiles(SRC_DIR);

  it('meets WCAG 2.1 AA (>= 4.5:1) color contrast for all core palette pairings', () => {
    // Primary dark surfaces: #080D1A (canvas) and #0F172A (card)
    const pairs: [string, string, string][] = [
      ['Primary text (#F8FAFC) on canvas (#080D1A)', '#F8FAFC', '#080D1A'],
      ['Secondary text slate-300 (#CBD5E1) on card (#0F172A)', '#CBD5E1', '#0F172A'],
      ['Muted text slate-400 (#94A3B8) on card (#0F172A)', '#94A3B8', '#0F172A'],
      ['Muted text slate-400 (#94A3B8) on canvas (#080D1A)', '#94A3B8', '#080D1A'],
      ['Cyan CTA button text (#020617) on cyan-400 (#22D3EE)', '#020617', '#22D3EE'],
      ['Cyan link cyan-300 (#67E8F9) on card (#0F172A)', '#67E8F9', '#0F172A'],
      ['Violet label violet-300 (#C4B5FD) on card (#0F172A)', '#C4B5FD', '#0F172A'],
      ['Emerald status emerald-300 (#6EE7B7) on card (#0F172A)', '#6EE7B7', '#0F172A'],
      ['Rose alert rose-300 (#FDA4AF) on card (#0F172A)', '#FDA4AF', '#0F172A'],
      ['Amber alert amber-200 (#FDE68A) on card (#0F172A)', '#FDE68A', '#0F172A'],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${label} contrast ratio was ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('contains zero low-contrast slate-500/slate-600 text classes or focus-outline suppressions', () => {
    const violations: string[] = [];
    const forbidden = /\b(text-slate-500|text-slate-600|placeholder:text-slate-500|focus:outline-none)\b/;

    for (const file of tsxFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        if (forbidden.test(line)) {
          violations.push(`${path.relative(ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it('enforces visible focus indicators, reduced motion, and forced-colors support in global CSS', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('outline: 2px solid #22d3ee');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('@media (forced-colors: active)');
  });

  it('provides semantic landmarks, skip-to-main focus target, and polite route announcements in App', () => {
    const app = fs.readFileSync(path.join(SRC_DIR, 'App.tsx'), 'utf8');
    expect(app).toContain('href="#main-content"');
    expect(app).toContain('id="main-content"');
    expect(app).toContain('tabIndex={-1}');
    expect(app).toContain('role="status"');
    expect(app).toContain('aria-live="polite"');
    expect(app).toContain('document.title');
    expect(app).toContain('<footer');
  });

  it('implements screen-reader-friendly assertive/polite live regions in FeedbackBanner', () => {
    const banner = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'ui', 'FeedbackBanner.tsx'),
      'utf8',
    );
    expect(banner).toContain("variant === 'error' ? 'alert' : 'status'");
    expect(banner).toContain("variant === 'error' ? 'assertive' : 'polite'");
    expect(banner).toContain('aria-atomic="true"');
  });

  it('implements keyboard-accessible navigation menu with Escape focus restoration and aria-controls', () => {
    const nav = fs.readFileSync(path.join(SRC_DIR, 'components', 'TopNav.tsx'), 'utf8');
    expect(nav).toContain('aria-label="Primary navigation"');
    expect(nav).toContain('aria-controls="mobile-primary-nav"');
    expect(nav).toContain('aria-expanded={mobileOpen}');
    expect(nav).toContain("event.key === 'Escape'");
    expect(nav).toContain('menuToggleRef.current?.focus()');
    expect(nav).toContain('aria-current={');
  });

  it('implements WAI-ARIA Tabs with roving tabindex and Arrow/Home/End keyboard navigation on LandingPage', () => {
    const landing = fs.readFileSync(path.join(SRC_DIR, 'components', 'LandingPage.tsx'), 'utf8');
    expect(landing).toContain('role="tablist"');
    expect(landing).toContain('role="tab"');
    expect(landing).toContain('role="tabpanel"');
    expect(landing).toContain('aria-selected=');
    expect(landing).toContain('aria-controls=');
    expect(landing).toContain('aria-labelledby=');
    expect(landing).toContain('ArrowRight');
    expect(landing).toContain('ArrowLeft');
  });

  it('implements accessible photo dropzone focus ring and semantic fieldset/labels in reporting flow', () => {
    const fp = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'report', 'FingerprintEditorSection.tsx'),
      'utf8',
    );
    const studio = fs.readFileSync(path.join(SRC_DIR, 'components', 'ReportStudio.tsx'), 'utf8');

    expect(fp).toContain('focus-within:ring-2');
    expect(fp).toContain('aria-label="Upload item photograph');
    expect(studio).toContain('<fieldset');
    expect(studio).toContain('<legend');
    expect(studio).toContain('aria-pressed={reportType === \'lost\'}');
    expect(studio).toContain('aria-describedby="description-privacy-hint"');
  });

  it('implements accessible dialog with aria-modal, Escape close, Tab focus trap, and focus restoration', () => {
    const explorer = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'MatchesExplorer.tsx'),
      'utf8',
    );
    expect(explorer).toContain('role="dialog"');
    expect(explorer).toContain('aria-modal="true"');
    expect(explorer).toContain('aria-labelledby="flag-modal-title"');
    expect(explorer).toContain("e.key === 'Escape'");
    expect(explorer).toContain("e.key !== 'Tab'");
    expect(explorer).toContain('lastFocusedRef.current?.focus()');
    expect(explorer).toContain('aria-pressed={filterType === t}');
  });

  it('provides accessible progressbar valuetext, responsive mobile report cards, and semantic table markup', () => {
    const score = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'ScoreBreakdownPanel.tsx'),
      'utf8',
    );
    const dashboard = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'UserDashboard.tsx'),
      'utf8',
    );

    expect(score).toContain('role="progressbar"');
    expect(score).toContain('aria-valuetext=');
    expect(dashboard).toContain('<caption className="sr-only">');
    expect(dashboard).toContain('scope="col"');
    expect(dashboard).toContain('md:hidden');
    expect(dashboard).toContain('hidden md:block');
  });
});
