import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

interface AxeNodeSummary {
  readonly html: string;
  readonly failureSummary?: string;
}

interface AxeViolationSummary {
  readonly id: string;
  readonly impact?: string | null;
  readonly description: string;
  readonly nodes: readonly AxeNodeSummary[];
}

interface RuntimeErrorCollector {
  assertClean: () => void;
}

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const THEME_LOCALE_MATRIX: ReadonlyArray<{
  readonly theme: 'light' | 'dark';
  readonly locale: 'de-AT' | 'en';
}> = [
  { theme: 'light', locale: 'de-AT' },
  { theme: 'light', locale: 'en' },
  { theme: 'dark', locale: 'de-AT' },
  { theme: 'dark', locale: 'en' },
];

function attachRuntimeErrorCollector(page: Page): RuntimeErrorCollector {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error.message);
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  return {
    assertClean: () => {
      expect(pageErrors, `Unexpected pageerror(s): ${pageErrors.join(' | ')}`).toEqual([]);
      expect(consoleErrors, `Unexpected console.error(s): ${consoleErrors.join(' | ')}`).toEqual([]);
    },
  };
}

function formatAxeViolations(violations: readonly AxeViolationSummary[]): string {
  return violations
    .map((violation) => {
      const nodes = violation.nodes
        .slice(0, 3)
        .map((node) => `  - ${node.html} (${node.failureSummary ?? 'no summary'})`)
        .join('\n');
      return `[${violation.impact ?? 'unknown'}] ${violation.id}: ${violation.description}\n${nodes}`;
    })
    .join('\n\n');
}

async function assertZeroBlockingAxeViolations(page: Page, contextLabel: string): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const blockingViolations = results.violations.filter(
    (violation) => violation.impact === 'critical' || violation.impact === 'serious',
  );
  expect(
    blockingViolations,
    `Axe critical/serious violations (${contextLabel}):\n${formatAxeViolations(blockingViolations)}`,
  ).toEqual([]);
}

async function startMockSession(page: Page): Promise<void> {
  const startBtn = page.getByTestId('start-session-btn');
  if (!(await startBtn.isVisible())) {
    return;
  }
  await startBtn.click();

  const endBtn = page.getByTestId('end-session-btn');
  const continueTextOnlyBtn = page.getByTestId('continue-text-only-btn');
  await expect(endBtn.or(continueTextOnlyBtn)).toBeVisible();

  if (await continueTextOnlyBtn.isVisible()) {
    await continueTextOnlyBtn.click();
  }
  await expect(endBtn).toBeVisible();
}

async function openMobileMenuIfNeeded(page: Page): Promise<boolean> {
  const mobileMenuBtn = page.getByRole('button', { name: /^(Menü|Menu)$/i });
  if (await mobileMenuBtn.isVisible()) {
    await mobileMenuBtn.click();
    return true;
  }
  return false;
}

async function setLocale(page: Page, targetLocale: 'de-AT' | 'en'): Promise<void> {
  if ((await page.locator('html').getAttribute('lang')) === targetLocale) {
    return;
  }

  let openedMobileMenu = false;
  let localeToggle = page.getByTestId('locale-toggle');

  if (!(await localeToggle.isVisible())) {
    openedMobileMenu = await openMobileMenuIfNeeded(page);
    localeToggle = page.getByTestId('locale-toggle');
  }

  if (await localeToggle.isVisible()) {
    const nestedButtons = localeToggle.locator('button');
    if ((await nestedButtons.count()) > 0) {
      const matcher = targetLocale === 'en' ? /^en$/i : /de-at/i;
      await localeToggle.getByRole('button', { name: matcher }).click();
    } else {
      await localeToggle.click();
    }
    if (openedMobileMenu) {
      await page.keyboard.press('Escape');
    }
  } else {
    const settingsTrigger = page.getByTestId('settings-trigger');
    await expect(settingsTrigger).toBeVisible();
    await settingsTrigger.click();
    const settingsSheet = page.getByTestId('settings-sheet');
    await expect(settingsSheet).toBeVisible();

    const localeSelect = settingsSheet.getByTestId('settings-locale-select');
    const tagName = await localeSelect.evaluate((el) => el.tagName);
    if (tagName === 'SELECT') {
      await localeSelect.selectOption(targetLocale);
    } else {
      await localeSelect.click();
      const optionMatcher =
        targetLocale === 'en' ? /English|Englisch/i : /Deutsch|German/i;
      await page.getByRole('option', { name: optionMatcher }).click();
    }
    await page.keyboard.press('Escape');
    await expect(settingsSheet).toBeHidden();
  }

  await expect(page.locator('html')).toHaveAttribute('lang', targetLocale);
}

async function setTheme(page: Page, targetTheme: 'light' | 'dark'): Promise<void> {
  const html = page.locator('html');
  const isDark = await html.evaluate((el) => el.classList.contains('dark'));
  if ((targetTheme === 'dark') === isDark) {
    return;
  }

  let openedMobileMenu = false;
  let themeToggle = page.getByTestId('theme-toggle');

  if (!(await themeToggle.isVisible())) {
    openedMobileMenu = await openMobileMenuIfNeeded(page);
    themeToggle = page.getByTestId('theme-toggle');
  }

  if (await themeToggle.isVisible()) {
    await themeToggle.click();
    if (openedMobileMenu) {
      await page.keyboard.press('Escape');
    }
  } else {
    const settingsTrigger = page.getByTestId('settings-trigger');
    await expect(settingsTrigger).toBeVisible();
    await settingsTrigger.click();
    const settingsSheet = page.getByTestId('settings-sheet');
    await expect(settingsSheet).toBeVisible();

    const themeSelect = settingsSheet.getByTestId('settings-theme-select');
    const tagName = await themeSelect.evaluate((el) => el.tagName);
    if (tagName === 'SELECT') {
      await themeSelect.selectOption(targetTheme);
    } else {
      await themeSelect.click();
      const optionMatcher = targetTheme === 'dark' ? /Dunkel|Dark/i : /Hell|Light/i;
      await page.getByRole('option', { name: optionMatcher }).click();
    }
    await page.keyboard.press('Escape');
    await expect(settingsSheet).toBeHidden();
  }

  if (targetTheme === 'dark') {
    await expect(html).toHaveClass(/dark/);
  } else {
    await expect(html).not.toHaveClass(/dark/);
  }
}

test.describe('WCAG 2.2 AA accessibility, keyboard, and reduced-motion suite', () => {
  let errors: RuntimeErrorCollector;

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === 'tablet',
      'Accessibility suite targets Desktop (1440x900) and Mobile (390x844) viewports',
    );
    errors = attachRuntimeErrorCollector(page);
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== 'skipped') {
      errors.assertClean();
    }
  });

  for (const combo of THEME_LOCALE_MATRIX) {
    test(`landing and import sheet have zero critical or serious axe violations in ${combo.theme} mode with ${combo.locale} locale`, async ({
      page,
    }, testInfo) => {
      await page.goto('/');
      await expect(page.getByTestId('landing-page')).toBeVisible();

      if (combo.locale === 'en') {
        await page.getByTestId('landing-locale-toggle').click();
      }
      if (combo.theme === 'dark') {
        await page.getByTestId('landing-theme-toggle').click();
        await expect(page.locator('html')).toHaveClass(/dark/);
      }

      await expect(page.locator('html')).toHaveAttribute('lang', combo.locale);
      await assertZeroBlockingAxeViolations(
        page,
        `landing / ${testInfo.project.name} / ${combo.theme} / ${combo.locale}`,
      );

      await page.getByTestId('landing-open-workspace-btn').click();
      await expect(page.getByTestId('workspace-shell')).toBeVisible();

      await page.getByTestId('empty-open-import-btn').click();
      await expect(page.getByTestId('import-company-sheet')).toBeVisible();
      await assertZeroBlockingAxeViolations(
        page,
        `import-sheet / ${testInfo.project.name} / ${combo.theme} / ${combo.locale}`,
      );
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('import-company-sheet')).toBeHidden();

      if (testInfo.project.name === 'mobile') {
        await page.getByTestId('mobile-tab-workflow').click();
      } else if (testInfo.project.name === 'tablet') {
        await page.getByTestId('tablet-tracker-trigger').click();
      }

      await page.getByTestId('rail-tab-audit').click();
      await expect(page.getByTestId('financial-audit-card')).toBeVisible();
      await assertZeroBlockingAxeViolations(
        page,
        `audit-tab / ${testInfo.project.name} / ${combo.theme} / ${combo.locale}`,
      );

      await page.getByTestId('rail-tab-documents').click();
      await expect(page.getByTestId('company-documents-panel')).toBeVisible();
      await assertZeroBlockingAxeViolations(
        page,
        `documents-tab / ${testInfo.project.name} / ${combo.theme} / ${combo.locale}`,
      );
    });

    test(`has zero critical or serious axe violations in ${combo.theme} mode with ${combo.locale} locale`, async ({
      page,
    }, testInfo) => {
      await page.goto('/?view=workspace');
      await expect(page.getByTestId('workspace-shell')).toBeVisible();

      await startMockSession(page);
      await setLocale(page, combo.locale);
      await setTheme(page, combo.theme);

      await expect(page.locator('html')).toHaveAttribute('lang', combo.locale);
      await assertZeroBlockingAxeViolations(
        page,
        `${testInfo.project.name} / ${combo.theme} / ${combo.locale}`,
      );
    });
  }

  test('supports keyboard Tab reachability and visible focus indicators across controls', async ({
    page,
  }) => {
    await page.goto('/?view=workspace');
    await expect(page.getByTestId('workspace-shell')).toBeVisible();

    const focusedControls = new Set<string>();
    let sawVisibleFocusIndicator = false;
    let reachedComposerOrPrimaryControl = false;

    for (let step = 0; step < 35; step += 1) {
      await page.keyboard.press('Tab');

      const focusInfo = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body || el === document.documentElement) {
          return null;
        }
        const style = window.getComputedStyle(el);
        const outlineWidth = Number.parseFloat(style.outlineWidth || '0');
        const hasOutline = style.outlineStyle !== 'none' && outlineWidth > 0;
        const hasBoxShadow = style.boxShadow !== 'none' && style.boxShadow !== '';
        const testId = el.getAttribute('data-testid');
        const label =
          testId ??
          el.getAttribute('aria-label') ??
          el.textContent?.trim().slice(0, 40) ??
          el.tagName;
        return {
          tagName: el.tagName,
          testId,
          key: `${el.tagName}:${label}`,
          matchesFocusVisible: el.matches(':focus-visible'),
          hasVisualRing: hasOutline || hasBoxShadow,
        };
      });

      if (!focusInfo) {
        continue;
      }

      focusedControls.add(focusInfo.key);
      if (focusInfo.matchesFocusVisible && focusInfo.hasVisualRing) {
        sawVisibleFocusIndicator = true;
      }
      if (
        focusInfo.testId === 'text-composer-input' ||
        focusInfo.testId === 'start-session-btn' ||
        focusInfo.testId === 'locale-toggle'
      ) {
        reachedComposerOrPrimaryControl = true;
      }
    }

    expect(focusedControls.size).toBeGreaterThanOrEqual(4);
    expect(sawVisibleFocusIndicator).toBe(true);
    expect(reachedComposerOrPrimaryControl).toBe(true);
  });

  test('renders cleanly with zero blocking violations under prefers-reduced-motion: reduce', async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?view=workspace');
    await expect(page.getByTestId('workspace-shell')).toBeVisible();

    const matchesReducedMotion = await page.evaluate(
      () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    expect(matchesReducedMotion).toBe(true);

    await startMockSession(page);

    const visualizer = page.getByTestId('audio-visualizer-canvas');
    await expect(visualizer).toBeVisible();
    await expect(page.getByTestId('ai-turn-state')).toBeVisible();

    // Verify CSS reduced-motion rule clamps transitions on controls
    const maxTransitionSec = await page.getByTestId('end-session-btn').evaluate((el) => {
      const raw = window.getComputedStyle(el).transitionDuration;
      return Math.max(
        ...raw.split(',').map((part) => {
          const trimmed = part.trim();
          if (trimmed.endsWith('ms')) {
            return Number.parseFloat(trimmed) / 1000;
          }
          return Number.parseFloat(trimmed) || 0;
        }),
      );
    });
    expect(maxTransitionSec).toBeLessThanOrEqual(0.01);

    await assertZeroBlockingAxeViolations(page, `${testInfo.project.name} / reduced-motion`);
  });
});
