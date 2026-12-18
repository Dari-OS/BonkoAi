import type { MockScenarioDefinition } from './index';

export const regelbesteuerungUidScenario: MockScenarioDefinition = {
  id: 'regelbesteuerung-uid',
  badge: 'USt + Verf 24',
  title: {
    'de-AT': 'Regelbesteuerung (> 55.000 EUR), UID & Ergänzungsersuchen',
    en: 'Standard VAT (> 55,000 EUR), UID & Ergänzungsersuchen',
  },
  summary: {
    'de-AT':
      '78.000 EUR Umsatz, Regelbesteuerung, 3-stufige Rechnungsgrenze (max. 400 EUR bis zur UID), eZustellung im USP, Bildschirmprüfung von Verf 24 und Finanzamt-Rückfrage.',
    en: '78,000 EUR revenue under standard VAT, 3-state invoicing capped at 400 EUR until UID arrives, mandatory USP eZustellung, Verf 24 screen inspection, and Finanzamt clarification.',
  },
  initialUpdatedAt: '2026-04-14T11:00:00.000Z',
  initialFacts: {
    rulesYear: 2026,
    businessStartDate: '2026-05-01',
    citizenshipGroup: 'at',
    idAustriaStatus: 'full',
    isFirstTimeFounder: true,
    useUspEgruendungBundle: true,
    activityDescription: 'Unternehmensberatung',
    tradeCategory: 'reglementiertes_gewerbe_standard',
    qualificationProof: 'available',
    expectedAnnualGrossRevenueEur: null,
    expectedAnnualProfitEur: null,
    isAlsoEmployedAsvg: false,
    vatRegime: 'unknown',
    hasEuCrossBorderServices: null,
    finanzamtRequestedClarification: false,
    plansEmployees: false,
    wantsFantasyName: false,
  },
  initialStepOverrides: {
    id_austria_setup: { status: 'completed' },
    neufog_neufoe2: { status: 'completed' },
    activity_classification: { status: 'completed' },
    qualification_proof: { status: 'completed' },
    gewerbeanmeldung_gisa: {
      status: 'async_waiting',
      waitMetadata: {
        startedAt: '2026-04-14T10:30:00.000Z',
        expectedMinDays: 1,
        expectedMaxDays: 14,
        blocking: false,
        authority: 'GISA_BH',
        documentExpectedKey: 'waitDocuments.gisaExtract',
        blocksScopeKey: 'waitBlocks.noneNonBlocking',
        referenceNumber: 'GISA-2026-77310',
      },
    },
    finanzonline_databox_setup: { status: 'completed' },
    finanzamt_verf24: { status: 'active' },
    oegk_elda_employees: { status: 'optional_inactive' },
    firmenbuch_eu: { status: 'optional_inactive' },
  },
  initialLegalStatus: {
    canWork: 'allowed',
    canIssueInvoices: 'not_yet',
    canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
    canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
    activeDeadlines: [
      { id: 'svs_1m', dueDate: '2026-06-01', labelKey: 'deadlines.svs1m' },
      {
        id: 'finanzamt_verf24_1m',
        dueDate: '2026-06-01',
        labelKey: 'deadlines.finanzamtVerf241m',
      },
    ],
    warningKeys: [],
  },
  initialActiveStepId: 'finanzamt_verf24',
  steps: [
    {
      id: 'regelbesteuerung-400-cap',
      label: {
        'de-AT': '1. 78.000 EUR & 400-EUR-Grenze',
        en: '1. 78,000 EUR & 400 EUR invoice cap',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.96,
        interimTranscripts: {
          'de-AT': [
            'Meine Unternehmensberatung ist im GISA eingereicht',
            'Ich rechne mit 78.000 Euro Umsatz und brauche Regelbesteuerung mit UID',
          ],
          en: [
            'My management consultancy is filed in GISA',
            'I expect 78,000 EUR revenue and need standard VAT with a UID number',
          ],
        },
        finalText: {
          'de-AT':
            'Die Unternehmensberatung ist mit Befähigungsnachweis bereits im GISA eingereicht. Ich erwarte 78.000 Euro Umsatz, 52.000 Euro Gewinn, habe B2B-Kunden in der EU und wähle die Regelbesteuerung.',
          en: 'My management consultancy trade filing is already submitted in GISA with qualification proof. I project 78,000 EUR revenue, 52,000 EUR profit, EU B2B clients, and standard VAT taxation.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-reg-1',
            toolName: 'check_kleinunternehmer_rule',
            affectedStepIds: ['uid_and_ezustellung'],
            summaryParams: { grossRevenueEur: 78000, thresholdEur: 55000 },
            undoMutationId: 'mut-reg-step1',
            patch: {
              updatedAt: '2026-04-14T11:02:00.000Z',
              lastMutationId: 'mut-reg-step1',
              triggeredByToolCallId: 'tc-reg-1',
              factChanges: {
                expectedAnnualGrossRevenueEur: 78000,
                expectedAnnualProfitEur: 52000,
                vatRegime: 'regelbesteuerung',
                hasEuCrossBorderServices: true,
              },
              stepChanges: [
                {
                  stepId: 'uid_and_ezustellung',
                  status: 'blocked_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-14T11:02:00.000Z',
                    expectedMinDays: 10,
                    expectedMaxDays: 28,
                    blocking: true,
                    authority: 'FINANZAMT',
                    documentExpectedKey: 'waitDocuments.uidBescheid',
                    blocksScopeKey: 'waitBlocks.blocksInvoicesOver400UntilUid',
                  },
                  aiNote: {
                    'de-AT': 'USP Mein Postkorb (eZustellung) aktivieren und UID über Verf 24 beantragen.',
                    en: 'Activate USP Mein Postkorb (eZustellung) and request UID in Verf 24.',
                  },
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'finanzamt_verf24',
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'limited_up_to_400',
                canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
                canIssueInvoicesReasonKey: 'capabilities.invoices.limitedUpTo400NoUid',
                activeDeadlines: [
                  { id: 'svs_1m', dueDate: '2026-06-01', labelKey: 'deadlines.svs1m' },
                  {
                    id: 'finanzamt_verf24_1m',
                    dueDate: '2026-06-01',
                    labelKey: 'deadlines.finanzamtVerf241m',
                  },
                ],
                warningKeys: ['warnings.b2bRecipientUidThreshold', 'warnings.euAcquisitionThreshold'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Da Ihr vollständiger Befähigungsnachweis im GISA vorliegt, dürfen Sie nach § 340 Abs. 1 GewO bereits arbeiten. Wegen 78.000 Euro Umsatz greift die Regelbesteuerung. Solange die UID-Nummer noch fehlt, sind nur Kleinbetragsrechnungen bis 400 Euro brutto (§ 11 Abs. 6 UStG) zulässig; höhere Rechnungen warten auf die UID. Aktivieren Sie zusätzlich die verpflichtende eZustellung über Mein Postkorb im USP.',
          en: 'Because your complete qualification proof was submitted with GISA, you may work immediately under § 340 Abs. 1 GewO. At 78,000 EUR revenue, standard VAT applies. Until your UID number is issued, only small-amount invoices up to 400 EUR gross (§ 11 Abs. 6 UStG) are permitted; larger invoices are blocked until UID assignment. Also activate mandatory eZustellung via USP Mein Postkorb.',
        },
      },
    },
    {
      id: 'verf24-screen-share',
      label: {
        'de-AT': '2. Verf 24 per Bildschirm prüfen',
        en: '2. Inspect Verf 24 via screen share',
      },
      userTurn: {
        modality: 'multimodal',
        sttConfidence: 0.97,
        interimTranscripts: {
          'de-AT': [
            'Ich teile meinen FinanzOnline Tab mit Verf 24',
            'Kannst du auf dem geteilten Bildschirm das Verf 24 Formular prüfen?',
          ],
          en: [
            'I am sharing my FinanzOnline tab with Verf 24',
            'Can you check the Verf 24 form on my shared screen?',
          ],
        },
        finalText: {
          'de-AT':
            'Ich teile jetzt meinen FinanzOnline-Tab mit dem Fragebogen Verf 24 und habe ihn samt UID-Antrag und USP eZustellung abgeschickt. Sieht die Übersicht richtig aus?',
          en: 'I am sharing my FinanzOnline tab showing form Verf 24 and just submitted it along with the UID request and USP eZustellung. Does the confirmation look right?',
        },
        attachment: {
          attachmentId: 'att-reg-screen-1',
          source: 'screen',
          width: 1280,
          height: 720,
          frameSeq: 24,
          caption: {
            'de-AT': 'FinanzOnline Verf 24 Bestätigung (Bildschirmfreigabe)',
            en: 'FinanzOnline Verf 24 confirmation (screen share)',
          },
        },
        videoAttention: {
          observing: true,
          source: 'screen',
          lastProcessedFrameSeq: 24,
        },
      },
      assistantTurn: {
        modality: 'multimodal',
        toolCalls: [
          {
            toolCallId: 'tc-reg-2',
            toolName: 'analyze_shared_screen',
            affectedStepIds: ['finanzamt_verf24', 'uid_and_ezustellung'],
            summaryParams: { form: 'Verf 24', source: 'screen' },
          },
          {
            toolCallId: 'tc-reg-3',
            toolName: 'update_workflow_step',
            affectedStepIds: ['svs_registration', 'finanzamt_verf24'],
            undoMutationId: 'mut-reg-step2',
            patch: {
              updatedAt: '2026-04-14T11:04:00.000Z',
              lastMutationId: 'mut-reg-step2',
              triggeredByToolCallId: 'tc-reg-3',
              stepChanges: [
                {
                  stepId: 'svs_registration',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-14T11:04:00.000Z',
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
                  stepId: 'finanzamt_verf24',
                  status: 'async_waiting',
                  waitMetadata: {
                    startedAt: '2026-04-14T11:04:00.000Z',
                    expectedMinDays: 7,
                    expectedMaxDays: 21,
                    blocking: false,
                    authority: 'FINANZAMT',
                    documentExpectedKey: 'waitDocuments.finanzamtSteuernummer',
                    blocksScopeKey: 'waitBlocks.noneNonBlocking',
                    referenceNumber: 'VERF24-2026-99104',
                  },
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'uid_and_ezustellung',
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'limited_up_to_400',
                canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
                canIssueInvoicesReasonKey: 'capabilities.invoices.limitedUpTo400NoUid',
                activeDeadlines: [],
                warningKeys: ['warnings.b2bRecipientUidThreshold'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Auf dem geteilten Bildschirm erkenne ich die erfolgreiche Übermittlung VERF24-2026-99104 inklusive UID-Antrag und aktiver Databox-Benachrichtigung. Pausieren Sie die Bildschirmfreigabe, bevor Sie Zugangsdaten oder Bankkonten öffnen. Denken Sie daran, ab einem Rechnungsbetrag über 10.000 Euro brutto bei B2B-Leistungen auch die UID des Empfängers anzugeben.',
          en: 'On your shared screen, I can confirm submission VERF24-2026-99104 with the UID request and Databox notifications enabled. Remember to pause screen sharing before entering credentials or bank details. Once your UID arrives, B2B invoices over 10,000 EUR gross must also list the recipient UID number.',
        },
        clearVideoAttentionOnEnd: true,
      },
    },
    {
      id: 'finanzamt-ergaenzungsersuchen',
      label: {
        'de-AT': '3. Ergänzungsersuchen (Databox)',
        en: '3. Finanzamt clarification request',
      },
      userTurn: {
        modality: 'voice',
        sttConfidence: 0.95,
        interimTranscripts: {
          'de-AT': [
            'In meiner Databox ist ein Ergänzungsersuchen angekommen',
            'Das Finanzamt möchte Nachweise zur Betriebsstätte und ersten Kunden',
          ],
          en: [
            'An Ergänzungsersuchen arrived in my Databox',
            'Finanzamt is asking for proof of my business location and first clients',
          ],
        },
        finalText: {
          'de-AT':
            'In der FinanzOnline Databox ist soeben ein Ergänzungsersuchen zu Verf 24 und dem UID-Antrag eingelangt. Das Finanzamt fragt nach Mietvertrag und Geschäftsnachweisen.',
          en: 'An Ergänzungsersuchen just arrived in my FinanzOnline Databox regarding Verf 24 and the UID application, requesting a lease or office proof and client engagements.',
        },
      },
      assistantTurn: {
        toolCalls: [
          {
            toolCallId: 'tc-reg-4',
            toolName: 'verify_authority_document',
            affectedStepIds: ['finanzamt_clarification', 'uid_and_ezustellung'],
            summaryParams: { documentType: 'Ergaenzungsersuchen' },
            undoMutationId: 'mut-reg-step3',
            patch: {
              updatedAt: '2026-04-14T11:06:00.000Z',
              lastMutationId: 'mut-reg-step3',
              triggeredByToolCallId: 'tc-reg-4',
              factChanges: {
                finanzamtRequestedClarification: true,
              },
              stepChanges: [
                {
                  stepId: 'finanzamt_clarification',
                  status: 'action_required',
                  waitMetadata: {
                    startedAt: '2026-04-14T11:06:00.000Z',
                    expectedMinDays: 7,
                    expectedMaxDays: 21,
                    blocking: true,
                    authority: 'FINANZAMT',
                    documentExpectedKey: 'waitDocuments.finanzamtClarificationNotice',
                    blocksScopeKey: 'waitBlocks.blocksInvoicesOver400UntilUid',
                    referenceNumber: 'FA-ERG-2026-3042',
                  },
                  aiNote: {
                    'de-AT':
                      'Mietvertrag/Wohnsitznachweis und erste Auftragsbestätigungen über FinanzOnline nachreichen.',
                    en: 'Upload lease or home-office proof and initial client contracts via FinanzOnline.',
                  },
                  updatedBy: 'agent',
                },
              ],
              activeStepId: 'finanzamt_clarification',
              legalStatus: {
                canWork: 'allowed',
                canIssueInvoices: 'limited_up_to_400',
                canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
                canIssueInvoicesReasonKey: 'capabilities.invoices.limitedUpTo400NoUid',
                activeDeadlines: [],
                warningKeys: ['warnings.b2bRecipientUidThreshold'],
              },
            },
          },
        ],
        text: {
          'de-AT':
            'Ein Ergänzungsersuchen vor der UID-Vergabe ist bei höheren Umsatzprognosen üblich. Laden Sie die angeforderten Unterlagen (Nutzungsnachweis für das Büro bzw. Home-Office sowie erste Angebote oder Verträge) direkt als Antwort in FinanzOnline hoch. Bis zur Zustellung des UID-Bescheids gilt weiterhin die 400-Euro-Grenze für Rechnungen.',
          en: 'An Ergänzungsersuchen before UID issuance is routine for higher revenue projections. Upload the requested office or home-office proof and initial client contracts directly in FinanzOnline. Until the UID notice arrives, invoicing remains capped at 400 EUR gross per Kleinbetragsrechnung.',
        },
      },
    },
  ],
};
