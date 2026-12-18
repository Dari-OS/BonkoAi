import type { MockScenarioDefinition } from './index';

export const zuverlaessigkeitsgewerbeNoIdScenario: MockScenarioDefinition = {
  id: 'zuverlaessigkeitsgewerbe-no-id',
  badge: '§ 95 GewO',
  title: {
    'de-AT': '§ 95 Zuverlässigkeitsgewerbe (ohne ID Austria)',
    en: '§ 95 Regulated Trade (Non-AT, No ID Austria)',
  },
  summary: {
    'de-AT':
      'Sicherheitsgewerbe mit nicht-österreichischer Staatsbürgerschaft, Erstregistrierung bei LPD oder Finanzamt, fehlender Befähigung und hartem § 95 Arbeitsverbot.',
    en: 'Security trade for a non-Austrian founder without ID Austria (LPD/Finanzamt venue), missing qualification proof, and strict § 95 work block until final ruling.',
  },
  initialUpdatedAt: '2026-04-12T10:00:00.000Z',
  initialFacts: {
    rulesYear: 2026,
    businessStartDate: null,
    citizenshipGroup: 'unknown',
    idAustriaStatus: 'unknown',
    isFirstTimeFounder: true,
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
    id_austria_setup: { status: 'active' },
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
  initialActiveStepId: 'id_austria_setup',
  steps: [
    {
      id: 'section-95-and-non-at-id-austria',
      label: {
        'de-AT': '1. Keine ID Austria (LPD) & § 95 Sperre',
        en: '1. No ID Austria (LPD) & § 95 block',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.94,
        interimTranscripts: {
          'de-AT': [
            'Ich bin deutscher Staatsbürger und habe noch keine ID Austria',
            'Ich möchte ab 1. Juni ein Sicherheitsgewerbe anmelden aber mein Zeugnis fehlt noch',
          ],
          en: [
            'I am a German citizen without ID Austria yet',
            'I want to register a security trade starting June 1 but my proof is missing',
          ],
        },
        finalText: {
          'de-AT':
            'Ich bin deutscher Staatsbürger, habe noch keine ID Austria und möchte ab 1. Juni ein Sicherheitsgewerbe anmelden. Mein Befähigungsnachweis fehlt derzeit noch.',
          en: 'I am a German citizen with no ID Austria yet and want to register a security trade (Sicherheitsgewerbe) starting June 1st. My qualification proof is still missing.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-zuv-1',
            toolName: 'lookup_gisa_trade',
            affectedStepIds: ['activity_classification', 'qualification_proof'],
            summaryParams: { tradeCategory: 'zuverlaessigkeitsgewerbe_95' },
          },
          {
            toolCallId: 'tc-zuv-2',
            toolName: 'update_workflow_facts',
            affectedStepIds: ['id_austria_setup', 'qualification_proof', 'gewerbeanmeldung_gisa'],
            undoMutationId: 'mut-zuv-step1',
            patch: {
              updatedAt: '2026-04-12T10:02:00.000Z',
              lastMutationId: 'mut-zuv-step1',
              triggeredByToolCallId: 'tc-zuv-2',
              factChanges: {
                businessStartDate: '2026-06-01',
                citizenshipGroup: 'non_at',
                idAustriaStatus: 'none',
                isFirstTimeFounder: true,
                useUspEgruendungBundle: false,
                activityDescription: 'Sicherheitsgewerbe (Bewachungsgewerbe)',
                tradeCategory: 'zuverlaessigkeitsgewerbe_95',
                qualificationProof: 'missing',
                expectedAnnualGrossRevenueEur: 85000,
                expectedAnnualProfitEur: 40000,
                vatRegime: 'regelbesteuerung',
              },
              stepChanges: [
                {
                  stepId: 'id_austria_setup',
                  status: 'action_required',
                  aiNote: {
                    'de-AT':
                      'Nicht-AT Erstregistrierung bei LPD oder Finanzamt Österreich (nicht Gemeinde).',
                    en: 'Non-AT initial registration at LPD or Finanzamt Österreich (not municipality).',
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
                  status: 'blocked_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-12T10:02:00.000Z',
                    expectedMinDays: 14,
                    expectedMaxDays: 60,
                    blocking: true,
                    authority: 'WKO',
                    documentExpectedKey: 'waitDocuments.section95Bescheid',
                    blocksScopeKey: 'waitBlocks.blocksWorkUntilQualificationApproved',
                  },
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'action_required',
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
              activeStepId: 'id_austria_setup',
              legalStatus: {
                canWork: 'blocked_section_95',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.blockedMissingQualification',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-07-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-07-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: [
                  'warnings.idAustriaRebrandedJune2025',
                  'warnings.idAustriaNonAtLpdFinanzamt',
                  'warnings.section95WaitBeforeWork',
                ],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Hier greifen zwei wichtige Besonderheiten. Erstens: Ohne österreichische Staatsbürgerschaft ist für die Erstregistrierung der App ID Austria (seit Juni 2025 Nachfolger von Digitales Amt) nicht die Gemeinde zuständig, sondern eine Landespolizeidirektion (LPD) oder das Finanzamt Österreich. Zweitens: Das Sicherheitsgewerbe ist ein § 95 GewO Zuverlässigkeitsgewerbe. Ohne vollständigen Befähigungsnachweis und rechtskräftigen Feststellungsbescheid besteht ein striktes Arbeitsverbot.',
          en: 'Two crucial rules apply here. First, as a non-Austrian citizen, initial registration for the ID Austria app (which replaced Digitales Amt in June 2025) must be done at a Landespolizeidirektion (LPD) or Finanzamt Österreich, not a municipality. Second, security trades fall under § 95 GewO reliability checks: without verified qualification proof and a legally binding approval notice, starting work is strictly prohibited.',
        },
      },
    },
    {
      id: 'id-austria-and-proof-camera',
      label: {
        'de-AT': '2. ID Austria (LPD) & Nachweis per Kamera',
        en: '2. ID Austria (LPD) & proof via camera',
      },
      userTurn: {
        modality: 'multimodal',
        sttConfidence: 0.95,
        interimTranscripts: {
          'de-AT': [
            'Ich war bei der LPD für ID Austria',
            'Ich habe ID Austria Vollfunktion und zeige mein Befähigungszeugnis',
          ],
          en: [
            'I activated ID Austria at the LPD',
            'I activated full ID Austria and am showing my qualification certificate',
          ],
        },
        finalText: {
          'de-AT':
            'Ich war bei der Landespolizeidirektion und habe jetzt ID Austria Vollfunktion. Hier zeige ich mein Befähigungszeugnis für das Sicherheitsgewerbe über die Kamera.',
          en: 'I visited the Landespolizeidirektion and now have full ID Austria. Here is my qualification certificate via the camera.',
        },
        attachment: {
          attachmentId: 'att-zuv-proof-1',
          source: 'camera',
          width: 1280,
          height: 720,
          frameSeq: 12,
          caption: {
            'de-AT': 'Befähigungszeugnis Sicherheitsgewerbe (Kamera)',
            en: 'Security trade qualification certificate (camera)',
          },
        },
        videoAttention: {
          observing: true,
          source: 'camera',
          lastProcessedFrameSeq: 12,
        },
      },
      assistantTurn: {
        modality: 'multimodal',
        toolCalls: [
          {
            toolCallId: 'tc-zuv-3',
            toolName: 'verify_authority_document',
            affectedStepIds: ['id_austria_setup', 'qualification_proof'],
            summaryParams: { stepId: 'qualification_proof', source: 'camera' },
            undoMutationId: 'mut-zuv-step2',
            patch: {
              updatedAt: '2026-04-12T10:04:00.000Z',
              lastMutationId: 'mut-zuv-step2',
              triggeredByToolCallId: 'tc-zuv-3',
              factChanges: {
                idAustriaStatus: 'full',
                qualificationProof: 'available',
                useUspEgruendungBundle: true,
              },
              stepChanges: [
                {
                  stepId: 'id_austria_setup',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'qualification_proof',
                  status: 'completed',
                  aiNote: {
                    'de-AT': 'Befähigungszeugnis vollständig erfasst.',
                    en: 'Qualification certificate verified.',
                  },
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'active',
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'gewerbeanmeldung_gisa',
              legalStatus: {
                canWork: 'blocked_section_95',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.blockedSection95',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-07-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-07-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.section95WaitBeforeWork', 'warnings.neufoe2TimingBeforeFiling'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'ID Austria Vollfunktion und Ihr Befähigungszeugnis sind damit vollständig erfasst. Sichern Sie vor der Einreichung noch die NeuFö 2 Erklärung. Beachten Sie aber weiterhin: Auch nach dem Absenden im GISA dürfen Sie die Tätigkeit erst nach Rechtskraft des § 95 Bescheids aufnehmen.',
          en: 'Your full ID Austria and qualification certificate are now verified. Complete NeuFö 2 before filing. Keep in mind that even after submitting the GISA filing, § 95 GewO still prohibits starting work until the approval notice reaches legal finality (Rechtskraft).',
        },
        clearVideoAttentionOnEnd: true,
      },
    },
    {
      id: 'section-95-blocking-wait',
      label: {
        'de-AT': '3. § 95 Bescheid-Wartezeit (Gesperrt)',
        en: '3. § 95 ruling wait (Blocked)',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.96,
        interimTranscripts: {
          'de-AT': [
            'Ich habe NeuFö 2 und den Antrag eingereicht',
            'Ich habe NeuFö 2 erledigt und das Sicherheitsgewerbe samt Nachweisen eingereicht',
          ],
          en: [
            'I submitted NeuFö 2 and the trade filing',
            'I completed NeuFö 2 and submitted the § 95 security trade filing with proof',
          ],
        },
        finalText: {
          'de-AT':
            'Ich habe NeuFö 2 bestätigt und die Anmeldung für das § 95 Sicherheitsgewerbe samt Befähigungszeugnis und Strafregisterbescheinigung eingereicht.',
          en: 'I completed NeuFö 2 and submitted the § 95 security trade application with my qualification certificate and criminal record clearance.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-zuv-4',
            toolName: 'update_workflow_step',
            affectedStepIds: ['neufog_neufoe2', 'gewerbeanmeldung_gisa'],
            undoMutationId: 'mut-zuv-step3',
            patch: {
              updatedAt: '2026-04-12T10:06:00.000Z',
              lastMutationId: 'mut-zuv-step3',
              triggeredByToolCallId: 'tc-zuv-4',
              stepChanges: [
                {
                  stepId: 'neufog_neufoe2',
                  status: 'completed',
                  updatedBy: 'agent',
                },
                {
                  stepId: 'gewerbeanmeldung_gisa',
                  status: 'blocked_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-12T10:06:00.000Z',
                    expectedMinDays: 21,
                    expectedMaxDays: 90,
                    blocking: true,
                    authority: 'GISA_BH',
                    documentExpectedKey: 'waitDocuments.section95Bescheid',
                    blocksScopeKey: 'waitBlocks.blocksWorkUntilSection95Rechtskraft',
                    referenceNumber: 'BH-95-2026-8831',
                  },
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'gewerbeanmeldung_gisa',
              legalStatus: {
                canWork: 'blocked_section_95',
                canIssueInvoices: 'not_yet',
                canWorkReasonKey: 'capabilities.work.blockedSection95',
                canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-07-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-07-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.section95WaitBeforeWork'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Die Einreichung ist unter Aktenzahl BH-95-2026-8831 als blockierendes Verfahren vorgemerkt (Prüffrist bis zu 90 Tage). Anders als beim freien Gewerbe bleibt der Status für Arbeit und Rechnungslegung gesperrt, bis der rechtskräftige Feststellungsbescheid nach § 95 GewO vorliegt.',
          en: 'Your filing is recorded under reference BH-95-2026-8831 as a blocking procedure (statutory processing window up to 90 days). Unlike a free trade, both working and invoicing remain blocked until the § 95 GewO determination notice becomes legally final.',
        },
      },
    },
  ],
};
