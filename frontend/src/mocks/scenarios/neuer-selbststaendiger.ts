import type { MockScenarioDefinition } from './index';

export const neuerSelbststaendigerScenario: MockScenarioDefinition = {
  id: 'neuer-selbststaendiger',
  badge: 'SVS + ASVG',
  title: {
    'de-AT': 'Neuer Selbstständiger + ASVG Mehrfachversicherung',
    en: 'Neuer Selbstständiger + ASVG Concurrent Employment',
  },
  summary: {
    'de-AT':
      'Fachautorin und Vortragende neben Vollzeitanstellung (ASVG), ohne GISA oder WKO, mit Gewinn unter 6.613,20 EUR und Erklärung zur 0-EUR SVS-Grenze.',
    en: 'Specialist author and lecturer alongside full-time ASVG employment, skipping GISA and WKO, with profit below 6,613.20 EUR and 0 EUR SVS threshold explanation.',
  },
  initialUpdatedAt: '2026-04-16T14:00:00.000Z',
  initialFacts: {
    rulesYear: 2026,
    businessStartDate: null,
    citizenshipGroup: 'at',
    idAustriaStatus: 'full',
    isFirstTimeFounder: true,
    useUspEgruendungBundle: false,
    activityDescription: null,
    tradeCategory: 'unknown',
    qualificationProof: 'unknown',
    expectedAnnualGrossRevenueEur: null,
    expectedAnnualProfitEur: null,
    isAlsoEmployedAsvg: null,
    vatRegime: 'unknown',
    hasEuCrossBorderServices: false,
    finanzamtRequestedClarification: false,
    plansEmployees: false,
    wantsFantasyName: false,
  },
  initialStepOverrides: {
    id_austria_setup: { status: 'completed' },
    activity_classification: { status: 'active' },
    oegk_elda_employees: { status: 'optional_inactive' },
    firmenbuch_eu: { status: 'optional_inactive' },
  },
  initialLegalStatus: {
    canWork: 'not_yet',
    canIssueInvoices: 'not_yet',
    canWorkReasonKey: 'capabilities.work.notYetClassificationMissing',
    canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
    activeDeadlines: [],
    warningKeys: [],
  },
  initialActiveStepId: 'activity_classification',
  steps: [
    {
      id: 'classify-neuer-selbststaendiger',
      label: {
        'de-AT': '1. Neuer Selbstständiger (ohne GISA)',
        en: '1. Neuer Selbstständiger (no GISA)',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.96,
        interimTranscripts: {
          'de-AT': [
            'Ich bin angestellt und möchte nebenbei als Vortragende arbeiten',
            'Ich bin vollzeit nach ASVG angestellt und möchte ab 15. Mai als Fachautorin starten',
          ],
          en: [
            'I am employed and want to lecture on the side',
            'I work full-time under ASVG and want to start as an author and lecturer on May 15',
          ],
        },
        finalText: {
          'de-AT':
            'Ich bin vollzeit angestellt (ASVG) und möchte ab 15. Mai nebenberuflich als Fachautorin und Vortragende arbeiten. ID Austria Vollfunktion habe ich bereits.',
          en: 'I am employed full-time under ASVG and want to work on the side as a specialist author and lecturer starting May 15th. I already have full ID Austria.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-ns-1',
            toolName: 'lookup_gisa_trade',
            affectedStepIds: [
              'activity_classification',
              'qualification_proof',
              'gewerbeanmeldung_gisa',
            ],
            summaryParams: { tradeCategory: 'neuer_selbststaendiger' },
          },
          {
            toolCallId: 'tc-ns-2',
            toolName: 'update_workflow_facts',
            affectedStepIds: [
              'neufog_neufoe2',
              'activity_classification',
              'qualification_proof',
              'gewerbeanmeldung_gisa',
              'svs_registration',
            ],
            undoMutationId: 'mut-ns-step1',
            patch: {
              updatedAt: '2026-04-16T14:02:00.000Z',
              lastMutationId: 'mut-ns-step1',
              triggeredByToolCallId: 'tc-ns-2',
              factChanges: {
                businessStartDate: '2026-05-15',
                citizenshipGroup: 'at',
                idAustriaStatus: 'full',
                isFirstTimeFounder: true,
                useUspEgruendungBundle: false,
                activityDescription: 'Fachautorin und Vortragstätigkeit',
                tradeCategory: 'neuer_selbststaendiger',
                qualificationProof: 'not_applicable',
                isAlsoEmployedAsvg: true,
              },
              stepChanges: [
                {
                  stepId: 'neufog_neufoe2',
                  status: 'skipped_by_branch',
                  skipReasonKey: 'skipReasons.noGisaForNeuerSelbststaendiger',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'activity_classification',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'qualification_proof',
                  status: 'skipped_by_branch',
                  skipReasonKey: 'skipReasons.noGisaForNeuerSelbststaendiger',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'skipped_by_branch',
                  skipReasonKey: 'skipReasons.noGisaForNeuerSelbststaendiger',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'svs_registration',
                  status: 'active',
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'svs_registration',
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.allowedNeuerSelbststaendiger',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-06-15', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-06-15',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.svsAsvgMehrfachversicherung'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Als Fachautorin und Vortragende fallen Sie unter die Neuen Selbstständigen außerhalb der Gewerbeordnung. Damit entfallen sowohl der Befähigungsnachweis als auch die Gewerbeanmeldung über GISA und eine WKO-Mitgliedschaft. Sie dürfen sofort ab 15. Mai starten; entscheidend sind die 1-Monats-Fristen für SVS und Verf 24 beim Finanzamt.',
          en: 'As a specialist author and lecturer, your work falls under Neue Selbstständige outside the Austrian Trade Code (GewO). Both qualification proof and GISA trade registration (along with WKO membership) are skipped. You may begin on May 15th immediately; the key obligations are the 1-month deadlines for SVS and Finanzamt Verf 24.',
        },
      },
    },
    {
      id: 'low-profit-svs-threshold',
      label: {
        'de-AT': '2. Gewinn unter 6.613,20 EUR (0 EUR SVS)',
        en: '2. Profit under 6,613.20 EUR (0 EUR SVS)',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.97,
        interimTranscripts: {
          'de-AT': [
            'Ich rechne mit 8.400 Euro Umsatz und 5.200 Euro Gewinn',
            'Mein Jahresgewinn wird bei rund 5.200 Euro liegen ohne EU-Leistungen',
          ],
          en: [
            'I expect 8,400 EUR revenue and 5,200 EUR profit',
            'My annual profit will be around 5,200 EUR with domestic clients only',
          ],
        },
        finalText: {
          'de-AT':
            'Ich erwarte im Jahr rund 8.400 Euro Umsatz und etwa 5.200 Euro Gewinn, ausschließlich mit Kunden in Österreich und ohne Dienstnehmer.',
          en: 'I expect around 8,400 EUR gross annual revenue and roughly 5,200 EUR annual profit, purely domestic in Austria with no employees.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-ns-3',
            toolName: 'check_kleinunternehmer_rule',
            affectedStepIds: ['svs_registration', 'uid_and_ezustellung'],
            summaryParams: { annualProfitEur: 5200, svsThresholdEur: 6613.2 },
            undoMutationId: 'mut-ns-step2',
            patch: {
              updatedAt: '2026-04-16T14:04:00.000Z',
              lastMutationId: 'mut-ns-step2',
              triggeredByToolCallId: 'tc-ns-3',
              factChanges: {
                expectedAnnualGrossRevenueEur: 8400,
                expectedAnnualProfitEur: 5200,
                vatRegime: 'kleinunternehmer',
                hasEuCrossBorderServices: false,
                plansEmployees: false,
                wantsFantasyName: false,
              },
              stepChanges: [
                {
                  stepId: 'uid_and_ezustellung',
                  status: 'skipped_by_branch',
                  skipReasonKey: 'skipReasons.noUidRequiredForDomesticKleinunternehmer',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'finanzamt_clarification',
                  status: 'skipped_by_branch',
                  skipReasonKey: 'skipReasons.noClarificationRequested',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'oegk_elda_employees',
                  status: 'optional_inactive',
                  skipReasonKey: 'skipReasons.noEmployeesPlanned',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'firmenbuch_eu',
                  status: 'optional_inactive',
                  skipReasonKey: 'skipReasons.noFantasyNameRequested',
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'svs_registration',
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'full',
                canWorkReasonKey: 'capabilities.work.allowedNeuerSelbststaendiger',
                canIssueInvoicesReasonKey: 'capabilities.invoices.fullKleinunternehmer',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-06-15', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-06-15',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: [
                  'warnings.svsAsvgMehrfachversicherung',
                  'warnings.svsKleinunternehmerExemption',
                  'warnings.icsExportReminder',
                ],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Bei 5.200 Euro erwartetem Jahresgewinn bleiben Sie als Neue Selbstständige unter der SVS-Versicherungsgrenze von 6.613,20 Euro im Jahr 2026 (Basis 551,10 Euro monatlich). Ohne Gewerbeberechtigung fällt unter dieser Grenze grundsätzlich 0 Euro Pflichtbeitrag bei der SVS an, da Sie über Ihre ASVG-Anstellung bereits voll versichert sind. Behalten Sie den Gewinn im Blick: Überschreiten Sie im Einkommensteuerbescheid die 6.613,20 Euro, setzt die SVS Beiträge nach. Umsatzsteuerlich greift die Kleinunternehmerregelung.',
          en: 'With 5,200 EUR projected annual profit, you remain below the 2026 SVS insurance threshold of 6,613.20 EUR per year (based on 551.10 EUR/month). As a Neue Selbstständige without a trade license, staying under 6,613.20 EUR means 0 EUR mandatory SVS contributions while your ASVG employment already covers health and pension. Monitor your year-end tax assessment carefully: crossing 6,613.20 EUR triggers retroactive SVS contributions. For VAT, the Kleinunternehmer exemption applies.',
        },
      },
    },
    {
      id: 'svs-and-verf24-filed',
      label: {
        'de-AT': '3. SVS Überschreitungsmeldung & Verf 24',
        en: '3. SVS notice & Verf 24 filed',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.96,
        interimTranscripts: {
          'de-AT': [
            'Ich habe die Meldung an die SVS und Verf 24 abgeschickt',
            'SVS-Erklärung unter der Grenze und Verf 24 sind in FinanzOnline eingereicht',
          ],
          en: [
            'I submitted the SVS notice and Verf 24',
            'I filed the SVS below-threshold notice and Verf 24 in FinanzOnline',
          ],
        },
        finalText: {
          'de-AT':
            'Ich habe die Erklärung zur Unterschreitung der Versicherungsgrenze bei der SVS sowie das Formular Verf 24 über FinanzOnline soeben übermittelt.',
          en: 'I just submitted the below-threshold notification to SVS and filed Verf 24 via FinanzOnline.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-ns-4',
            toolName: 'update_workflow_step',
            affectedStepIds: ['svs_registration', 'finanzonline_databox_setup', 'finanzamt_verf24'],
            undoMutationId: 'mut-ns-step3',
            patch: {
              updatedAt: '2026-04-16T14:06:00.000Z',
              lastMutationId: 'mut-ns-step3',
              triggeredByToolCallId: 'tc-ns-4',
              stepChanges: [
                {
                  stepId: 'svs_registration',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-16T14:06:00.000Z',
                    expectedMinDays: 10,
                    expectedMaxDays: 30,
                    blocking: false,
                    authority: 'SVS',
                    documentExpectedKey: 'waitDocuments.svsWelcomeAndAssessment',
                    blocksScopeKey: 'waitBlocks.noneNonBlocking',
                    referenceNumber: 'SVS-NS-2026-1049',
                  },
                  updatedBy: 'agent',
                },
                {
                  stepId: 'finanzonline_databox_setup',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'finanzamt_verf24',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-16T14:06:00.000Z',
                    expectedMinDays: 7,
                    expectedMaxDays: 21,
                    blocking: false,
                    authority: 'FINANZAMT',
                    documentExpectedKey: 'waitDocuments.finanzamtSteuernummer',
                    blocksScopeKey: 'waitBlocks.noneNonBlocking',
                  },
                  updatedBy: 'agent',
                },
              ],
              activeStepId: null,
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'full',
                canWorkReasonKey: 'capabilities.work.allowedNeuerSelbststaendiger',
                canIssueInvoicesReasonKey: 'capabilities.invoices.fullKleinunternehmer',
                activeDeadlines: [],
                warningKeys: ['warnings.svsAsvgMehrfachversicherung', 'warnings.icsExportReminder'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Beide Fristmeldungen sind sauber erledigt. Sie können Ihre Vortrags- und Autorentätigkeit uneingeschränkt ausüben und Rechnungen ohne Umsatzsteuer (Kleinunternehmerregelung) ausstellen, während Sie auf die Rückmeldung der SVS (SVS-NS-2026-1049) und die Steuernummer in der FinanzOnline Databox warten.',
          en: 'Both statutory filings are complete. You can freely pursue your lecturing and writing work and issue VAT-exempt invoices under the Kleinunternehmer regime while waiting asynchronously for your SVS confirmation (SVS-NS-2026-1049) and your Steuernummer in the FinanzOnline Databox.',
        },
      },
    },
  ],
};
