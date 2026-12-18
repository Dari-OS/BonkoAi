import { z } from 'zod';
import type { EinzelunternehmenFacts, WorkflowStepId } from '@/domain/einzelunternehmen/types';
import type { WorkflowStepRuntimeState } from './workflow';
import {
  EinzelunternehmenFactsSchema,
  FactKeySchema,
  TradeCategorySchema,
  VatRegimeSchema,
  WorkflowStepIdSchema,
  WorkflowStepRuntimeStateSchema,
} from './schemas';

export type CompanyOrigin = 'agent_founding' | 'imported';

export interface CompanyIdentifiers {
  readonly gisaNumber?: string;
  readonly taxNumber?: string;
  readonly uidNumber?: string;
  readonly firmenbuchNumber?: string;
  readonly svsAccountNumber?: string;
}

export type CompanyDocumentCategory =
  | 'trade'
  | 'tax'
  | 'svs'
  | 'identity'
  | 'bookkeeping'
  | 'other';

export type CompanyDocumentStatus = 'verified' | 'draft' | 'pending';

export type CompanyDocumentSource = 'uploaded' | 'imported' | 'agent_draft';

export interface CompanyDocument {
  readonly id: string;
  readonly title: string;
  readonly category: CompanyDocumentCategory;
  readonly status: CompanyDocumentStatus;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly summary: string;
  readonly source: CompanyDocumentSource;
  readonly createdAt: string;
}

export type AuditSeverity = 'ok' | 'attention' | 'critical';

export type AuditCategory = 'trade' | 'svs' | 'tax' | 'bookkeeping';

export type AuditFindingCode =
  | 'trade_missing'
  | 'trade_proof_needed'
  | 'trade_verified'
  | 'id_austria_ok'
  | 'id_austria_pending'
  | 'vat_ku_ok'
  | 'vat_ku_tolerance'
  | 'vat_ku_exceeded'
  | 'vat_regel_ok'
  | 'vat_regel_needs_uid'
  | 'vat_unknown'
  | 'svs_exemption'
  | 'svs_filing_open'
  | 'svs_filed'
  | 'neufog_active'
  | 'eu_uid_u15'
  | 'uid_valid'
  | 'uid_invalid';

export interface AuditFinding {
  readonly id: string;
  readonly code?: AuditFindingCode;
  readonly severity: AuditSeverity;
  readonly category: AuditCategory;
  readonly title: string;
  readonly detail: string;
  readonly citation?: string;
}

export interface CompanyAuditSummary {
  readonly readinessScore: number;
  readonly openObligationsCount: number;
  readonly estimatedAnnualRevenueEur: number | null;
  readonly estimatedAnnualProfitEur: number | null;
  readonly vatThresholdLimitEur: number;
  readonly vatThresholdRatio: number;
  readonly findings: readonly AuditFinding[];
  readonly lastAuditedAt: string;
}

export interface CompanyRecord {
  readonly companyId: string;
  readonly name: string;
  readonly legalForm: 'einzelunternehmen';
  readonly origin: CompanyOrigin;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly identifiers: CompanyIdentifiers;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly activeStepId: WorkflowStepId | null;
  readonly documents: readonly CompanyDocument[];
  readonly auditSummary: CompanyAuditSummary;
}

export interface ListCompaniesResponse {
  readonly companies: readonly CompanyRecord[];
  readonly activeCompanyId: string | null;
}

export interface CreateCompanyRequest {
  readonly name?: string;
  readonly activityDescription?: string | null;
  readonly origin?: CompanyOrigin;
}

export interface CreateCompanyResponse {
  readonly company: CompanyRecord;
}

export interface ImportCompanyRequest {
  readonly name: string;
  readonly gisaNumber?: string;
  readonly taxNumber?: string;
  readonly uidNumber?: string;
  readonly firmenbuchNumber?: string;
  readonly svsAccountNumber?: string;
  readonly tradeCategory?: EinzelunternehmenFacts['tradeCategory'];
  readonly vatRegime?: EinzelunternehmenFacts['vatRegime'];
  readonly expectedAnnualGrossRevenueEur?: number | null;
  readonly expectedAnnualProfitEur?: number | null;
  readonly activityDescription?: string | null;
  readonly isAlsoEmployedAsvg?: boolean | null;
  readonly hasEuCrossBorderServices?: boolean | null;
  readonly importedFiles?: ReadonlyArray<{
    readonly title: string;
    readonly fileName?: string;
    readonly mimeType?: string;
    readonly sizeBytes?: number;
    readonly summary: string;
  }>;
}

export interface ImportCompanyResponse {
  readonly company: CompanyRecord;
  readonly importedCompletedStepIds: readonly WorkflowStepId[];
}

export interface UpdateCompanyRequest {
  readonly name?: string;
  readonly identifiers?: Partial<CompanyIdentifiers>;
  readonly facts?: EinzelunternehmenFacts;
  readonly userLockedFacts?: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps?: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly activeStepId?: WorkflowStepId | null;
}

export interface UpdateCompanyResponse {
  readonly company: CompanyRecord;
}

export interface DeleteCompanyResponse {
  readonly companyId: string;
  readonly deleted: boolean;
}

export interface AddCompanyDocumentRequest {
  readonly title: string;
  readonly category: CompanyDocumentCategory;
  readonly status?: CompanyDocumentStatus;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly summary: string;
  readonly source?: CompanyDocumentSource;
}

export interface AddCompanyDocumentResponse {
  readonly company: CompanyRecord;
  readonly document: CompanyDocument;
}

export const CompanyIdentifiersSchema = z.object({
  gisaNumber: z.string().optional(),
  taxNumber: z.string().optional(),
  uidNumber: z.string().optional(),
  firmenbuchNumber: z.string().optional(),
  svsAccountNumber: z.string().optional(),
}) satisfies z.ZodType<CompanyIdentifiers>;

export const CompanyDocumentCategorySchema = z.enum([
  'trade',
  'tax',
  'svs',
  'identity',
  'bookkeeping',
  'other',
]);

export const CompanyDocumentStatusSchema = z.enum(['verified', 'draft', 'pending']);
export const CompanyDocumentSourceSchema = z.enum(['uploaded', 'imported', 'agent_draft']);

export const CompanyDocumentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  category: CompanyDocumentCategorySchema,
  status: CompanyDocumentStatusSchema,
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
  summary: z.string(),
  source: CompanyDocumentSourceSchema,
  createdAt: z.string().min(1),
}) satisfies z.ZodType<CompanyDocument>;

export const AuditFindingCodeSchema = z.enum([
  'trade_missing',
  'trade_proof_needed',
  'trade_verified',
  'id_austria_ok',
  'id_austria_pending',
  'vat_ku_ok',
  'vat_ku_tolerance',
  'vat_ku_exceeded',
  'vat_regel_ok',
  'vat_regel_needs_uid',
  'vat_unknown',
  'svs_exemption',
  'svs_filing_open',
  'svs_filed',
  'neufog_active',
  'eu_uid_u15',
  'uid_valid',
  'uid_invalid',
]);

export const AuditFindingSchema = z.object({
  id: z.string().min(1),
  code: AuditFindingCodeSchema.optional(),
  severity: z.enum(['ok', 'attention', 'critical']),
  category: z.enum(['trade', 'svs', 'tax', 'bookkeeping']),
  title: z.string().min(1),
  detail: z.string(),
  citation: z.string().optional(),
}) satisfies z.ZodType<AuditFinding>;

export const CompanyAuditSummarySchema = z.object({
  readinessScore: z.number().min(0).max(100),
  openObligationsCount: z.number().int().nonnegative(),
  estimatedAnnualRevenueEur: z.number().nullable(),
  estimatedAnnualProfitEur: z.number().nullable(),
  vatThresholdLimitEur: z.number().positive(),
  vatThresholdRatio: z.number().min(0),
  findings: z.array(AuditFindingSchema),
  lastAuditedAt: z.string().min(1),
}) satisfies z.ZodType<CompanyAuditSummary>;

export const CompanyRecordSchema = z.object({
  companyId: z.string().min(1),
  name: z.string().min(1),
  legalForm: z.literal('einzelunternehmen'),
  origin: z.enum(['agent_founding', 'imported']),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  identifiers: CompanyIdentifiersSchema,
  facts: EinzelunternehmenFactsSchema,
  userLockedFacts: z.array(FactKeySchema),
  steps: z.record(WorkflowStepIdSchema, WorkflowStepRuntimeStateSchema),
  activeStepId: WorkflowStepIdSchema.nullable(),
  documents: z.array(CompanyDocumentSchema),
  auditSummary: CompanyAuditSummarySchema,
}) satisfies z.ZodType<CompanyRecord>;

export const ListCompaniesResponseSchema = z.object({
  companies: z.array(CompanyRecordSchema),
  activeCompanyId: z.string().nullable(),
}) satisfies z.ZodType<ListCompaniesResponse>;

export const CreateCompanyRequestSchema = z.object({
  name: z.string().optional(),
  activityDescription: z.string().nullable().optional(),
  origin: z.enum(['agent_founding', 'imported']).optional(),
}) satisfies z.ZodType<CreateCompanyRequest>;

export const CreateCompanyResponseSchema = z.object({
  company: CompanyRecordSchema,
}) satisfies z.ZodType<CreateCompanyResponse>;

export const ImportCompanyRequestSchema = z.object({
  name: z.string().min(1),
  gisaNumber: z.string().optional(),
  taxNumber: z.string().optional(),
  uidNumber: z.string().optional(),
  firmenbuchNumber: z.string().optional(),
  svsAccountNumber: z.string().optional(),
  tradeCategory: TradeCategorySchema.optional(),
  vatRegime: VatRegimeSchema.optional(),
  expectedAnnualGrossRevenueEur: z.number().nullable().optional(),
  expectedAnnualProfitEur: z.number().nullable().optional(),
  activityDescription: z.string().nullable().optional(),
  isAlsoEmployedAsvg: z.boolean().nullable().optional(),
  hasEuCrossBorderServices: z.boolean().nullable().optional(),
  importedFiles: z
    .array(
      z.object({
        title: z.string().min(1),
        fileName: z.string().optional(),
        mimeType: z.string().optional(),
        sizeBytes: z.number().nonnegative().optional(),
        summary: z.string(),
      }),
    )
    .optional(),
}) satisfies z.ZodType<ImportCompanyRequest>;

export const ImportCompanyResponseSchema = z.object({
  company: CompanyRecordSchema,
  importedCompletedStepIds: z.array(WorkflowStepIdSchema),
}) satisfies z.ZodType<ImportCompanyResponse>;

export const UpdateCompanyRequestSchema = z.object({
  name: z.string().optional(),
  identifiers: CompanyIdentifiersSchema.partial().optional(),
  facts: EinzelunternehmenFactsSchema.optional(),
  userLockedFacts: z.array(FactKeySchema).optional(),
  steps: z.record(WorkflowStepIdSchema, WorkflowStepRuntimeStateSchema).optional(),
  activeStepId: WorkflowStepIdSchema.nullable().optional(),
}) satisfies z.ZodType<UpdateCompanyRequest>;

export const UpdateCompanyResponseSchema = z.object({
  company: CompanyRecordSchema,
}) satisfies z.ZodType<UpdateCompanyResponse>;

export const DeleteCompanyResponseSchema = z.object({
  companyId: z.string().min(1),
  deleted: z.boolean(),
}) satisfies z.ZodType<DeleteCompanyResponse>;

export const AddCompanyDocumentRequestSchema = z.object({
  title: z.string().min(1),
  category: CompanyDocumentCategorySchema,
  status: CompanyDocumentStatusSchema.optional(),
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
  summary: z.string(),
  source: CompanyDocumentSourceSchema.optional(),
}) satisfies z.ZodType<AddCompanyDocumentRequest>;

export const AddCompanyDocumentResponseSchema = z.object({
  company: CompanyRecordSchema,
  document: CompanyDocumentSchema,
}) satisfies z.ZodType<AddCompanyDocumentResponse>;
