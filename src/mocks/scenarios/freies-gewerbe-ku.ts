import type { MockScenarioDefinition } from './index';

export const freiesGewerbeKuScenario: MockScenarioDefinition = {
  id: 'freies-gewerbe-ku',
  badge: '§ 340 GewO',
  title: {
    'de-AT': 'Freies Gewerbe + Kleinunternehmer (IT)',
    en: 'Free Trade + Kleinunternehmer (IT)',
  },
  summary: {
    'de-AT':
      'IT-Beratung und Webentwicklung mit voller ID Austria, NeuFö 2, 42.000 EUR Umsatz und sofortiger Ausübung über GISA-Express.',
    en: 'IT consulting and web development with full ID Austria, NeuFö 2, 42,000 EUR revenue, and immediate operation via GISA-Express.',
  },
  initialUpdatedAt: '2026-04-10T09:00:00.000Z',
  initialFacts: {
    rulesYear: 2026,
    businessStartDate: null,
    citizenshipGroup: 'at',
    idAustriaStatus: 'full',
    isFirstTimeFounder: null,
    useUspEgruendungBundle: null,
    activityDescription: null,
    tradeCategory: 'unknown',
    qualificationProof: 'unknown',
    expectedAnnualGrossRevenueEur: null,
    expectedAnnualProfitEur: null,
    isAlsoEmployedAsvg: false,
    vatRegime: 'unknown',
    hasEuCrossBorderServices: false,
    finanzamtRequestedClarification: false,
    plansEmployees: false,
    wantsFantasyName: false,
  },
  initialStepOverrides: {
    id_austria_setup: {
      status: 'completed',
      aiNote: {
        'de-AT': 'ID Austria Vollfunktion bereits aktiv.',
        en: 'Full ID Austria function is already active.',
      },
    },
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
      id: 'classify-it-trade',
      label: {
        'de-AT': '1. IT-Tätigkeit & NeuFö 2',
        en: '1. IT activity & NeuFö 2',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.96,
        interimTranscripts: {
          'de-AT': [
            'Ich möchte mich als IT-Berater',
            'Ich möchte mich als IT-Berater und Webentwickler ab 1. Mai selbstständig machen',
          ],
          en: [
            'I want to register as an IT consultant',
            'I want to start an IT consulting and web development sole proprietorship on May 1',
          ],
        },
        finalText: {
          'de-AT':
            'Ich möchte mich als IT-Berater und Webentwickler ab 1. Mai selbstständig machen. Ich habe die österreichische Staatsbürgerschaft, volle ID Austria und gründe zum ersten Mal.',
          en: 'I want to start an IT consulting and web development business on May 1st. I am an Austrian citizen, already have full ID Austria, and am a first-time founder.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-fg-1',
            toolName: 'lookup_gisa_trade',
            affectedStepIds: ['activity_classification', 'qualification_proof', 'gewerbeanmeldung_gisa'],
            summaryParams: { tradeCategory: 'freies_gewerbe' },
          },
          {
            toolCallId: 'tc-fg-2',
            toolName: 'update_workflow_facts',
            affectedStepIds: ['neufog_neufoe2', 'activity_classification', 'qualification_proof'],
            undoMutationId: 'mut-fg-step1',
            patch: {
              updatedAt: '2026-04-10T09:01:30.000Z',
              lastMutationId: 'mut-fg-step1',
              triggeredByToolCallId: 'tc-fg-2',
              factChanges: {
                businessStartDate: '2026-05-01',
                citizenshipGroup: 'at',
                idAustriaStatus: 'full',
                isFirstTimeFounder: true,
                useUspEgruendungBundle: true,
                activityDescription: 'IT-Beratung und Webentwicklung',
                tradeCategory: 'freies_gewerbe',
                qualificationProof: 'not_applicable',
              },
              stepChanges: [
                {
                  stepId: 'id_austria_setup',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'neufog_neufoe2',
                  status: 'action_required',
                  aiNote: {
                    'de-AT': 'NeuFö 2 vor Einreichung im USP ausfüllen.',
                    en: 'Complete NeuFö 2 before submitting in USP.',
                  },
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
                  skipReasonKey: 'skipReasons.noQualificationNeededForFreeTrade',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'active',
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'neufog_neufoe2',
              legalStatus: {
                canWork: 'not_yet',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.notYetGisaPending',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-06-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-06-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.neufoe2TimingBeforeFiling'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'IT-Beratung und Webentwicklung fallen in Österreich unter das freie Gewerbe (Dienstleistungen in der automatischen Datenverarbeitung und Informationstechnik). Sie brauchen keinen Befähigungsnachweis. Da Ihre ID Austria Vollfunktion aktiv ist, können Sie alles gebündelt über USP eGründung (GISA-Express) einreichen. Wichtig: Füllen Sie die NeuFö 2 Erklärung unbedingt vor oder bei der Anmeldung aus, da sie nachträglich nicht mehr beantragt werden kann.',
          en: 'IT consulting and web development qualify as a free trade (Freies Gewerbe) in Austria, so no qualification proof is needed. Because your ID Austria full function is active, you can bundle the filing via USP eGründung (GISA-Express). Make sure to complete the NeuFö 2 declaration before or at the time of filing, as it cannot be claimed retroactively.',
        },
      },
    },
    {
      id: 'kleinunternehmer-check',
      label: {
        'de-AT': '2. Umsatz 42.000 EUR & USt',
        en: '2. 42,000 EUR revenue & VAT',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.95,
        interimTranscripts: {
          'de-AT': [
            'Ich rechne im ersten Jahr mit rund',
            'Ich rechne im ersten Jahr mit rund 42.000 Euro Umsatz und 28.000 Euro Gewinn',
          ],
          en: [
            'I expect around 42,000 EUR gross revenue',
            'I expect around 42,000 EUR gross revenue and 28,000 EUR profit this year',
          ],
        },
        finalText: {
          'de-AT':
            'Ich rechne im ersten Jahr mit rund 42.000 Euro Bruttoumsatz und 28.000 Euro Gewinn. Ich habe keine EU-Kunden und plane vorerst keine Dienstnehmer.',
          en: 'I expect roughly 42,000 EUR gross annual revenue and 28,000 EUR profit, with domestic clients only and no employees planned yet.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-fg-3',
            toolName: 'check_kleinunternehmer_rule',
            affectedStepIds: ['svs_registration', 'uid_and_ezustellung'],
            summaryParams: { grossRevenueEur: 42000, thresholdEur: 55000 },
            undoMutationId: 'mut-fg-step2',
            patch: {
              updatedAt: '2026-04-10T09:03:00.000Z',
              lastMutationId: 'mut-fg-step2',
              triggeredByToolCallId: 'tc-fg-3',
              factChanges: {
                expectedAnnualGrossRevenueEur: 42000,
                expectedAnnualProfitEur: 28000,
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
              activeStepId: 'gewerbeanmeldung_gisa',
              legalStatus: {
                canWork: 'not_yet',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.notYetGisaPending',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-06-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-06-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.neufoe2TimingBeforeFiling', 'warnings.icsExportReminder'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Mit 42.000 Euro Bruttoumsatz bleiben Sie klar unter der Kleinunternehmergrenze von 55.000 Euro brutto (mit 10 % Toleranz bis 60.500 Euro). Sie verrechnen daher keine Umsatzsteuer und brauchen ohne EU-Geschäfte keine UID-Nummer. Bei 28.000 Euro Gewinn greift die reguläre SVS-Pflichtversicherung inklusive 12,95 Euro Unfallversicherung monatlich.',
          en: 'At 42,000 EUR gross revenue, you stay comfortably below the 55,000 EUR Kleinunternehmer VAT threshold (with a 10% tolerance up to 60,500 EUR). You will invoice without VAT and do not need a UID number for domestic clients. With 28,000 EUR projected profit, standard SVS social insurance applies, including the 2026 accident rate of 12.95 EUR per month.',
        },
      },
    },
    {
      id: 'gisa-express-submitted',
      label: {
        'de-AT': '3. GISA-Express & Verf 24 eingereicht',
        en: '3. GISA-Express & Verf 24 filed',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.97,
        interimTranscripts: {
          'de-AT': [
            'Ich habe NeuFö 2 und die Anmeldung im USP abgeschickt',
            'Ich habe NeuFö 2, GISA-Express und Verf 24 gerade im USP eingereicht',
          ],
          en: [
            'I just completed NeuFö 2 and GISA',
            'I just submitted NeuFö 2, GISA-Express, and Verf 24 in USP',
          ],
        },
        finalText: {
          'de-AT':
            'Ich habe NeuFö 2 bestätigt und die Gewerbeanmeldung über GISA-Express sowie Verf 24 und die SVS-Meldung im USP gerade abgeschickt.',
          en: 'I completed NeuFö 2 and just submitted my trade registration via GISA-Express along with Verf 24 and the SVS notification in USP.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-fg-4',
            toolName: 'update_workflow_step',
            affectedStepIds: [
              'neufog_neufoe2',
              'gewerbeanmeldung_gisa',
              'svs_registration',
              'finanzonline_databox_setup',
              'finanzamt_verf24',
            ],
            undoMutationId: 'mut-fg-step3',
            patch: {
              updatedAt: '2026-04-10T09:05:00.000Z',
              lastMutationId: 'mut-fg-step3',
              triggeredByToolCallId: 'tc-fg-4',
              stepChanges: [
                {
                  stepId: 'neufog_neufoe2',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-10T09:05:00.000Z',
                    expectedMinDays: 1,
                    expectedMaxDays: 14,
                    blocking: false,
                    authority: 'GISA_BH',
                    documentExpectedKey: 'waitDocuments.gisaExtract',
                    blocksScopeKey: 'waitBlocks.noneNonBlocking',
                    referenceNumber: 'GISA-2026-41082',
                  },
                  updatedBy: 'agent',
                },
                {
                  stepId: 'svs_registration',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-10T09:05:00.000Z',
                    expectedMinDays: 7,
                    expectedMaxDays: 28,
                    blocking: false,
                    authority: 'SVS',
                    documentExpectedKey: 'waitDocuments.svsWelcomeAndAssessment',
                    blocksScopeKey: 'waitBlocks.noneNonBlocking',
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
                    startedAt: '2026-04-10T09:05:00.000Z',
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
                canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
                canIssueInvoicesReasonKey: 'capabilities.invoices.fullKleinunternehmer',
                activeDeadlines: [],
                warningKeys: ['warnings.icsExportReminder'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Alles Wesentliche ist eingereicht. Nach § 340 Abs. 1 GewO dürfen Sie ab dem geplanten Startdatum sofort arbeiten und Rechnungen ohne USt-Ausweis (Kleinunternehmerregelung) ausstellen. Auf den GISA-Auszug, die SVS-Begrüßung und Ihre Steuernummer in der FinanzOnline Databox warten Sie nicht-blockierend im Hintergrund.',
          en: 'All core filings are submitted. Under § 340 Abs. 1 GewO, you may start working immediately on your start date and issue VAT-exempt invoices under the Kleinunternehmer regime. Waiting for the GISA extract, SVS confirmation, and Steuernummer in your FinanzOnline Databox is non-blocking.',
        },
      },
    },
  ],
};
