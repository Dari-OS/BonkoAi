export type CompanyStage = 'planned' | 'active' | 'dormant' | 'closed';

export interface CompanyProfile {
  readonly name: string | null;
  readonly owner: string | null;
  readonly legal_form: string | null;
  readonly stage: CompanyStage | null;
  readonly activity: string | null;
  readonly trade: string | null;
  readonly trade_kind: string | null;
  readonly industry: string | null;
  readonly founded_on: string | null;
  readonly address: string | null;
  readonly state: string | null;
  readonly insurance: string | null;
  readonly tax_number: string | null;
  readonly vat_id: string | null;
  readonly small_business: boolean | null;
  readonly register_number: string | null;
  readonly gisa_number: string | null;
  readonly employees: number | null;
  readonly notes: string | null;
}

export interface BonkoUser {
  readonly id: number;
  readonly username: string;
  readonly created_at: number;
}

export interface BonkoAuthResponse {
  readonly user: BonkoUser;
  readonly token: string;
  readonly expires_at: number;
}

export interface BonkoMeResponse {
  readonly user: BonkoUser;
  readonly company: CompanyProfile;
  readonly creation_graph: string | null;
}

export interface BonkoGraphSummary {
  readonly id: string;
  readonly start: string;
  readonly title: string;
  readonly steps: number;
  readonly creates_company: boolean;
}

export type UploadedDocumentFormat = 'text' | 'pdf' | 'image';

export interface UploadedDocument {
  readonly id: string;
  readonly name: string;
  readonly format: UploadedDocumentFormat;
  readonly bytes: number;
}

export class BonkoApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(params: { status: number; code: string; message: string }) {
    super(params.message);
    this.name = 'BonkoApiError';
    this.status = params.status;
    this.code = params.code;
  }
}

export type BonkoClientFrame =
  | { readonly type: 'start'; readonly graph?: string }
  | {
      readonly type: 'message';
      readonly text: string;
      readonly documents?: readonly string[];
      readonly approve?: boolean;
    }
  | { readonly type: 'cancel' };

export type BonkoServerFrame =
  | {
      readonly type: 'ready';
      readonly graph: string | null;
      readonly spec: unknown;
      readonly auto?: boolean;
      readonly protocol: number;
      readonly company: CompanyProfile;
    }
  | {
      readonly type: 'graph_chosen';
      readonly run: number;
      readonly graph: string;
      readonly title: string;
      readonly spec: unknown;
      readonly reason: string;
    }
  | {
      readonly type: 'run_started';
      readonly run: number;
      readonly follow_up: boolean;
      readonly answer: boolean;
    }
  | {
      readonly type: 'step';
      readonly run: number;
      readonly id: string;
      readonly title: string;
      readonly path: readonly string[];
    }
  | {
      readonly type: 'text_delta';
      readonly run: number;
      readonly text: string;
    }
  | {
      readonly type: 'tool_start';
      readonly run: number;
      readonly id: string;
      readonly name: string;
      readonly args: unknown;
    }
  | {
      readonly type: 'tool_end';
      readonly run: number;
      readonly id: string;
      readonly name: string;
      readonly ok: boolean;
      readonly output: string;
      readonly truncated: boolean;
    }
  | {
      readonly type: 'retry';
      readonly run: number;
      readonly turn: number;
    }
  | {
      readonly type: 'company_updated';
      readonly run: number;
      readonly company: CompanyProfile;
    }
  | {
      readonly type: 'run_paused';
      readonly run: number;
      readonly question: string;
      readonly confirm?: boolean;
      readonly path: readonly string[];
      readonly requested_documents?: readonly string[];
    }
  | {
      readonly type: 'run_finished';
      readonly run: number;
      readonly answer: string;
      readonly path: readonly string[];
      readonly reentered: string | null;
      readonly usage: unknown;
    }
  | {
      readonly type: 'run_failed';
      readonly run: number;
      readonly code: string;
      readonly message: string;
      readonly resumable?: boolean;
    }
  | {
      readonly type: 'error';
      readonly code: string;
      readonly message: string;
    };
