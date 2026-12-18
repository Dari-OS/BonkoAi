import { expect, test, type Locator, type Page } from '@playwright/test';

interface RuntimeErrorCollector {
  assertClean: () => void;
}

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

async function startMockSession(page: Page): Promise<void> {
  const startBtn = page.getByTestId('start-session-btn');
  await expect(startBtn).toBeVisible();
  await startBtn.click();

  const endBtn = page.getByTestId('end-session-btn');
  const continueTextOnlyBtn = page.getByTestId('continue-text-only-btn');
  await expect(endBtn.or(continueTextOnlyBtn)).toBeVisible();

  if (await continueTextOnlyBtn.isVisible()) {
    await continueTextOnlyBtn.click();
  }

  await expect(endBtn).toBeVisible();
  await expect(page.getByTestId('connection-status-pill')).toContainText(/Verbunden|Connected/i);
}

async function switchLocale(page: Page, targetLocale: 'de-AT' | 'en'): Promise<void> {
  const currentLang = await page.locator('html').getAttribute('lang');
  if (currentLang === targetLocale) {
    return;
  }

  const localeToggle = page.getByTestId('locale-toggle');
  await expect(localeToggle).toBeVisible();

  const nestedButtons = localeToggle.locator('button');
  if ((await nestedButtons.count()) > 0) {
    const matcher = targetLocale === 'en' ? /^en$/i : /de-at/i;
    await localeToggle.getByRole('button', { name: matcher }).click();
  } else {
    await localeToggle.click();
  }

  await expect(page.locator('html')).toHaveAttribute('lang', targetLocale);
}

async function openMockDevTools(page: Page): Promise<Locator> {
  const drawer = page.getByTestId('mock-devtools-drawer');
  if (!(await drawer.isVisible())) {
    const toggle = page.getByTestId('mock-devtools-toggle');
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(drawer).toBeVisible();
  }
  return drawer;
}

async function closeMockDevTools(page: Page): Promise<void> {
  const drawer = page.getByTestId('mock-devtools-drawer');
  if (await drawer.isVisible()) {
    const closeBtn = drawer.getByRole('button', { name: 'Close Mock DevTools' });
    await closeBtn.click();
    await expect(drawer).toBeHidden();
  }
}

async function runScenarioToEnd(
  page: Page,
  scenarioId:
    | 'freies-gewerbe-ku'
    | 'zuverlaessigkeitsgewerbe-no-id'
    | 'regelbesteuerung-uid'
    | 'neuer-selbststaendiger',
): Promise<void> {
  await openMockDevTools(page);

  const instantSpeedBtn = page.getByTestId('mock-speed-instant');
  if (await instantSpeedBtn.isEnabled()) {
    await instantSpeedBtn.click();
  }

  await page.getByTestId(`mock-scenario-${scenarioId}`).click();

  const jumpEndBtn = page.getByTestId('mock-jump-end');
  if (await jumpEndBtn.isEnabled()) {
    await jumpEndBtn.click();
  }

  await closeMockDevTools(page);
}

async function injectFault(
  page: Page,
  faultId:
    | 'mid_speech_barge_in'
    | 'ai_observing_screen'
    | 'network_drop_replay'
    | 'autoplay_blocked'
    | 'idle_warning_10s'
    | 'permission_denied'
    | 'workflow_occ_conflict',
): Promise<void> {
  await openMockDevTools(page);
  await page.getByTestId(`mock-fault-${faultId}`).click();
  await closeMockDevTools(page);
}

test.describe('Austrian Financial Folio landing, persistent companies, and workspace flow', () => {
  let errors: RuntimeErrorCollector;

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'tablet', 'Run workspace onboarding flow on desktop and mobile');
    errors = attachRuntimeErrorCollector(page);
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== 'skipped') {
      errors.assertClean();
    }
  });

  test('opens direct AI workspace from landing, imports persistent company, checks audit and documents, and returns home', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    await expect(page.getByTestId('landing-page')).toBeVisible();

    const landingOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(landingOverflow.scrollWidth).toBeLessThanOrEqual(landingOverflow.innerWidth);

    await page.getByTestId('landing-open-workspace-btn').click();
    await expect(page.getByTestId('workspace-shell')).toBeVisible();
    await expect(page).toHaveURL(/\?view=workspace/);

    if (testInfo.project.name === 'mobile') {
      await page.getByTestId('mobile-tab-workflow').click();
    }

    await expect(page.getByTestId('company-switcher')).toBeVisible();
    await page.getByTestId('import-company-btn').click();
    await expect(page.getByTestId('import-company-sheet')).toBeVisible();

    await page.getByTestId('import-sample-btn').click();
    await expect(page.getByTestId('import-company-name')).toHaveValue('Atelier Donau e.U.');
    await page.getByTestId('import-submit-btn').click();
    await expect(page.getByTestId('import-company-sheet')).toBeHidden();

    await expect(page.getByTestId('company-switcher')).toContainText('Atelier Donau e.U.');
    if (testInfo.project.name === 'desktop') {
      await expect(page.getByTestId('topbar-active-company')).toHaveText('Atelier Donau e.U.');
    }

    await page.getByTestId('rail-tab-audit').click();
    await expect(page.getByTestId('financial-audit-card')).toBeVisible();
    await expect(page.getByTestId('financial-audit-card')).toContainText('92');

    await page.getByTestId('rail-tab-documents').click();
    await expect(page.getByTestId('company-documents-panel')).toBeVisible();
    await expect(page.getByTestId('company-documents-panel')).toContainText('34981204');

    await page.reload();
    await expect(page.getByTestId('workspace-shell')).toBeVisible();
    if (testInfo.project.name === 'mobile') {
      await page.getByTestId('mobile-tab-workflow').click();
    }
    await expect(page.getByTestId('company-switcher')).toContainText('Atelier Donau e.U.');

    await page.getByTestId('topbar-brand-home-btn').click();
    await expect(page.getByTestId('landing-page')).toBeVisible();
  });
});

test.describe('Desktop workspace (1440x900)', () => {
  let errors: RuntimeErrorCollector;

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop-only workspace suite');
    errors = attachRuntimeErrorCollector(page);
    await page.goto('/?view=workspace');
    await expect(page.getByTestId('workspace-shell')).toBeVisible();
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== 'skipped') {
      errors.assertClean();
    }
  });

  test('starts mock session, verifies connection pill, and switches de-AT/en locale and light/dark theme', async ({
    page,
  }) => {
    const statusPill = page.getByTestId('connection-status-pill');
    await expect(statusPill).toBeVisible();
    await expect(statusPill).toContainText(/Nicht verbunden|Disconnected/i);

    await startMockSession(page);

    await expect(page.locator('html')).toHaveAttribute('lang', 'de-AT');
    await switchLocale(page, 'en');
    await expect(statusPill).toContainText(/Connected/i);

    await switchLocale(page, 'de-AT');
    await expect(statusPill).toContainText(/Verbunden/i);

    const html = page.locator('html');
    const themeToggle = page.getByTestId('theme-toggle');
    await expect(themeToggle).toBeVisible();
    const initiallyDark = await html.evaluate((el) => el.classList.contains('dark'));

    await themeToggle.click();
    if (initiallyDark) {
      await expect(html).not.toHaveClass(/dark/);
    } else {
      await expect(html).toHaveClass(/dark/);
    }

    await themeToggle.click();
    if (initiallyDark) {
      await expect(html).toHaveClass(/dark/);
    } else {
      await expect(html).not.toHaveClass(/dark/);
    }
  });

  test('runs Austrian legal scenarios and verifies work, blocked_waiting, and 3-state invoicing capabilities', async ({
    page,
  }) => {
    await startMockSession(page);

    const capabilityStrip = page.getByTestId('legal-capability-strip');
    const capabilityWork = page.getByTestId('capability-work');
    const capabilityInvoices = page.getByTestId('capability-invoices');
    await expect(capabilityStrip).toBeVisible();

    // 1. Freies Gewerbe + Kleinunternehmer: work allowed, full invoicing
    await runScenarioToEnd(page, 'freies-gewerbe-ku');
    await expect(capabilityWork).toContainText(/Zulässig|Allowed/i);
    await expect(capabilityInvoices).toContainText(/Uneingeschränkt|Unrestricted/i);
    await expect(page.getByTestId('pending-authorities-tray')).toBeVisible();

    // 2. § 95 Zuverlässigkeitsgewerbe without ID Austria: blocked_waiting & blocked work
    await runScenarioToEnd(page, 'zuverlaessigkeitsgewerbe-no-id');
    await expect(capabilityWork).toContainText(/Gesperrt|Blocked/i);
    await expect(capabilityWork).toContainText(/95/);
    await expect(capabilityInvoices).toContainText(/Noch nicht|Not yet/i);

    const pendingTray = page.getByTestId('pending-authorities-tray');
    await expect(pendingTray).toContainText(/Blockierend|Blocking|Gesperrt|Blocked/i);
    await expect(pendingTray).toContainText(/BH-95-2026-8831/);

    const gisaStep = page.getByTestId('workflow-step-gewerbeanmeldung_gisa');
    if (await gisaStep.isVisible()) {
      await expect(gisaStep).toContainText(/Gesperrt|Blocked/i);
    }

    // 3. Regelbesteuerung + missing UID: 3-state invoicing (<= 400 EUR advisory)
    await runScenarioToEnd(page, 'regelbesteuerung-uid');
    await expect(capabilityWork).toContainText(/Zulässig|Allowed/i);
    await expect(capabilityInvoices).toContainText(/400/);

    await capabilityInvoices.click();
    await expect(
      page.getByTestId('capability-popover-invoices').or(page.getByRole('dialog')).first(),
    ).toContainText(/400/);
    await page.keyboard.press('Escape');
  });

  test('sends typed text via composer and supports mid-speech barge-in interruption', async ({
    page,
  }) => {
    await startMockSession(page);

    const transcriptFeed = page.getByTestId('transcript-feed');
    await expect(transcriptFeed).toBeVisible();
    await expect(page.getByTestId('first-run-empty')).toBeVisible();

    const composerInput = page.getByTestId('text-composer-input');
    const sendBtn = page.getByTestId('text-composer-send');

    const promptText = 'Wie funktioniert Verf 24 beim Finanzamt?';
    await composerInput.fill(promptText);
    await sendBtn.click();

    await expect(page.getByTestId('first-run-empty')).toBeHidden();
    await expect(transcriptFeed).toContainText(promptText);
    await expect(transcriptFeed).toContainText(/Verf 24|FinanzOnline/i);
    await expect(page.getByTestId('ai-turn-state')).toContainText(/Bereit|Ready/i);

    await injectFault(page, 'mid_speech_barge_in');

    const interruptBtn = page.getByTestId('interrupt-btn');
    const interruptedMarker = transcriptFeed.getByText(/unterbrochen|interrupted/i).first();

    // Support both self-completing fault scripts and active speaking turns requiring user interrupt click
    await expect(interruptedMarker.or(interruptBtn)).toBeVisible();
    if ((await interruptBtn.isVisible()) && (await interruptBtn.isEnabled())) {
      await interruptBtn.click();
    }

    await expect(transcriptFeed).toContainText(/unterbrochen|interrupted/i);
    await expect(page.getByTestId('ai-turn-state')).not.toContainText(/Spricht|Speaking/i);
  });

  test('opens Case Profile drawer, previews and applies fact diff, and exports .ics deadlines', async ({
    page,
  }) => {
    await startMockSession(page);

    await page.getByTestId('case-profile-trigger').click();
    const drawer = page.getByTestId('case-profile-drawer');
    await expect(drawer).toBeVisible();

    const startDateInput = drawer
      .getByLabel(/Tätigkeitsbeginn|start date/i)
      .or(drawer.locator('input[type="date"]').first());
    await startDateInput.first().fill('2026-06-01');

    const activityInput = drawer.getByLabel(/Tätigkeitsbeschreibung|activity description/i);
    if ((await activityInput.count()) > 0) {
      await activityInput.first().fill('IT-Beratung und Softwareentwicklung');
    }

    const diffPreview = drawer.getByTestId('fact-diff-preview');
    await expect(diffPreview).toBeVisible();
    await expect(diffPreview).toContainText(/SVS|Verf 24|2026-07-01|Frist|deadline/i);

    const applyBtn = drawer.getByTestId('fact-diff-apply');
    await expect(applyBtn).toBeEnabled();
    await applyBtn.click();

    await expect(page.getByTestId('legal-capability-strip')).toContainText(/SVS|Verf 24/i);

    const drawerIcsBtn = drawer.getByTestId('ics-export-btn');
    const drawerIcsByRole = drawer.getByRole('button', { name: /\.ics|Kalender|calendar/i });

    let exportTarget: Locator;
    if ((await drawerIcsBtn.count()) > 0) {
      exportTarget = drawerIcsBtn.first();
    } else if ((await drawerIcsByRole.count()) > 0) {
      exportTarget = drawerIcsByRole.first();
    } else {
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      exportTarget = page.getByTestId('process-tracker').getByTestId('ics-export-btn');
    }

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportTarget.click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.ics$/i);
  });

  test('activates video mode, toggles Document Review Split, and pauses vision transmission', async ({
    page,
  }) => {
    await startMockSession(page);

    const screenBtn = page
      .getByTestId('video-mode-screen')
      .or(page.getByTestId('vision-trigger-screen'))
      .first();
    const cameraBtn = page
      .getByTestId('video-mode-camera')
      .or(page.getByTestId('vision-trigger-camera'))
      .first();

    if ((await screenBtn.isVisible()) && (await screenBtn.isEnabled())) {
      await screenBtn.click();
    } else {
      await cameraBtn.click();
    }

    const videoStage = page.getByTestId('video-stage');
    await expect(videoStage).toBeVisible();

    const splitToggle = page.getByTestId('video-split-toggle').first();
    await expect(splitToggle).toBeVisible();
    await splitToggle.click();

    const pauseBtn = page.getByTestId('video-pause-btn').first();
    await expect(pauseBtn).toBeVisible();
    const initialPressed = await pauseBtn.getAttribute('aria-pressed');
    await pauseBtn.click();

    if (initialPressed !== null) {
      await expect(pauseBtn).toHaveAttribute(
        'aria-pressed',
        initialPressed === 'true' ? 'false' : 'true',
      );
    } else {
      await expect(videoStage).toContainText(/pausiert|fortsetzen|paused|resume/i);
    }

    // Resume vision and verify AI observing screen fault badge
    await pauseBtn.click();
    await injectFault(page, 'ai_observing_screen');
    await expect(page.getByTestId('video-ai-observing-badge')).toBeVisible();

    await page
      .getByTestId('video-mode-off')
      .or(page.getByTestId('vision-trigger-off'))
      .first()
      .click();
    await expect(videoStage).toBeHidden();
  });

  test('handles idle warning countdown extension fault', async ({ page }) => {
    await startMockSession(page);
    await injectFault(page, 'idle_warning_10s');

    const idleModal = page.getByTestId('idle-countdown-modal');
    await expect(idleModal).toBeVisible();

    const extendBtn = page.getByTestId('idle-extend-btn');
    await expect(extendBtn).toBeVisible();
    await extendBtn.click();

    await expect(idleModal).toBeHidden();
    await expect(page.getByTestId('connection-status-pill')).toContainText(/Verbunden|Connected/i);
  });

  test('handles autoplay blocked banner and unlocks audio playback', async ({ page }) => {
    await startMockSession(page);
    await injectFault(page, 'autoplay_blocked');

    const unlockBanner = page.getByTestId('audio-unlock-banner');
    await expect(unlockBanner).toBeVisible();

    const unlockBtn = page.getByTestId('audio-unlock-btn');
    await expect(unlockBtn).toBeVisible();
    await unlockBtn.click();

    await expect(unlockBanner).toBeHidden();
  });

  test('handles network drop replay fault and recovers connection cleanly', async ({ page }) => {
    await startMockSession(page);
    await injectFault(page, 'network_drop_replay');

    const reconnectBanner = page.getByTestId('reconnect-banner');
    const replayText = page.getByTestId('transcript-feed').getByText(/wiederhergestellt|restored/i);
    await expect(reconnectBanner.or(replayText)).toBeVisible();

    await expect(page.getByTestId('connection-status-pill')).toContainText(/Verbunden|Connected/i, {
      timeout: 8000,
    });
  });

  test('handles permission denied modal and falls back to text-only session', async ({ page }) => {
    await startMockSession(page);
    await injectFault(page, 'permission_denied');

    const permissionModal = page.getByTestId('permission-modal');
    await expect(permissionModal).toBeVisible();

    const continueTextOnlyBtn = page.getByTestId('continue-text-only-btn');
    await expect(continueTextOnlyBtn).toBeVisible();
    await continueTextOnlyBtn.click();

    await expect(permissionModal).toBeHidden();
    await expect(page.getByTestId('end-session-btn')).toBeVisible();
  });
});

test.describe('Tablet workspace (900x1024)', () => {
  let errors: RuntimeErrorCollector;

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'tablet', 'Tablet-only workspace suite');
    errors = attachRuntimeErrorCollector(page);
    await page.goto('/?view=workspace');
    await expect(page.getByTestId('workspace-shell')).toBeVisible();
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== 'skipped') {
      errors.assertClean();
    }
  });

  test('opens tracker sheet from tablet-tracker-trigger and closes on Escape without horizontal overflow', async ({
    page,
  }) => {
    const trigger = page.getByTestId('tablet-tracker-trigger');
    await expect(trigger).toBeVisible();

    const tracker = page.getByTestId('process-tracker');
    await expect(tracker).toBeHidden();

    await trigger.click();
    await expect(tracker).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(tracker).toBeHidden();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  });
});

test.describe('Mobile workspace (390x844)', () => {
  let errors: RuntimeErrorCollector;

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile-only workspace suite');
    errors = attachRuntimeErrorCollector(page);
    await page.goto('/?view=workspace');
    await expect(page.getByTestId('workspace-shell')).toBeVisible();
  });

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== 'skipped') {
      errors.assertClean();
    }
  });

  test('switches between assistant and workflow tabs without horizontal overflow and meets 44px touch targets', async ({
    page,
  }) => {
    const assistantTab = page.getByTestId('mobile-tab-assistant');
    const workflowTab = page.getByTestId('mobile-tab-workflow');
    await expect(assistantTab).toBeVisible();
    await expect(workflowTab).toBeVisible();

    const optionalVisibleTopBarTestIds = [
      'start-session-btn',
      'settings-trigger',
      'case-profile-trigger',
      'locale-toggle',
      'theme-toggle',
    ];
    for (const testId of optionalVisibleTopBarTestIds) {
      const btn = page.getByTestId(testId);
      if (await btn.isVisible()) {
        const box = await btn.boundingBox();
        if (box) {
          expect(box.height, `${testId} touch target height`).toBeGreaterThanOrEqual(44);
        }
      }
    }

    await startMockSession(page);

    const composerInput = page.getByTestId('text-composer-input');
    await expect(composerInput).toBeVisible();
    await expect(composerInput).toBeEnabled();
    await composerInput.fill('Mobiler Entwurf bleibt erhalten');

    // Assert zero horizontal overflow on Assistant tab
    const assistantOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(assistantOverflow.scrollWidth).toBeLessThanOrEqual(assistantOverflow.innerWidth);

    // Assert >= 44px bounding box height on key visible interactive buttons
    const requiredButtonTestIds = [
      'mobile-tab-assistant',
      'mobile-tab-workflow',
      'text-composer-send',
      'mic-mute-btn',
      'ptt-toggle-btn',
    ];
    for (const testId of requiredButtonTestIds) {
      const btn = page.getByTestId(testId);
      await expect(btn, `Expected ${testId} to be visible on mobile`).toBeVisible();
      const box = await btn.boundingBox();
      expect(box, `Expected bounding box for ${testId}`).not.toBeNull();
      if (box) {
        expect(box.height, `${testId} touch target height`).toBeGreaterThanOrEqual(44);
      }
    }

    // Switch to Workflow tab and verify Process Tracker + zero horizontal overflow
    await workflowTab.click();
    await expect(page.getByTestId('process-tracker')).toBeVisible();

    const workflowOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(workflowOverflow.scrollWidth).toBeLessThanOrEqual(workflowOverflow.innerWidth);

    // Switch back to Assistant tab and verify composer draft is preserved
    await assistantTab.click();
    await expect(composerInput).toBeVisible();
    await expect(composerInput).toHaveValue('Mobiler Entwurf bleibt erhalten');
  });
});
