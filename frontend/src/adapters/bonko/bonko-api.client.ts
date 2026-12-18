import {
  BonkoApiError,
  type BonkoAuthResponse,
  type BonkoGraphSummary,
  type BonkoMeResponse,
  type CompanyProfile,
  type UploadedDocument,
} from './types';

export interface BonkoApiClientOptions {
  readonly baseUrl?: string;
  readonly getToken?: () => string | null | undefined;
  readonly fetchImpl?: typeof fetch;
}

function defaultBaseUrl(): string {
  const configured = import.meta.env.VITE_BONKO_BASE_URL?.trim();
  return configured ? configured.replace(/\/+$/, '') : '/bonko';
}

function fallbackErrorCode(status: number): string {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'not_logged_in';
    case 403:
      return 'origin_not_allowed';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 422:
      return 'unprocessable_entity';
    case 507:
      return 'insufficient_storage';
    default:
      return 'internal_error';
  }
}

async function parseErrorResponse(response: Response): Promise<BonkoApiError> {
  const status = response.status;
  const text = await response.text().catch(() => '');
  if (text) {
    try {
      const parsed = JSON.parse(text) as { code?: unknown; message?: unknown };
      if (typeof parsed.code === 'string' && typeof parsed.message === 'string') {
        return new BonkoApiError({
          status,
          code: parsed.code,
          message: parsed.message,
        });
      }
    } catch {
      // Plain-text refusal from bonko-server (e.g. /documents 400/413/415/422/507).
    }
    return new BonkoApiError({
      status,
      code: fallbackErrorCode(status),
      message: text.trim(),
    });
  }
  return new BonkoApiError({
    status,
    code: fallbackErrorCode(status),
    message: response.statusText || `HTTP ${status}`,
  });
}

export class BonkoApiClient {
  readonly baseUrl: string;
  private readonly getToken?: () => string | null | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BonkoApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? defaultBaseUrl()).replace(/\/+$/, '');
    this.getToken = options.getToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = { ...extra };
    const token = this.getToken?.()?.trim();
    if (token) {
      out.Authorization = `Bearer ${token}`;
    }
    return out;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      credentials: 'include',
      ...init,
      headers: this.headers(init.headers as Record<string, string> | undefined),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as T;
  }

  async health(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/health`, {
        method: 'GET',
        credentials: 'include',
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async listGraphs(): Promise<BonkoGraphSummary[]> {
    return await this.requestJson<BonkoGraphSummary[]>('/graphs', { method: 'GET' });
  }

  async getGraph(id: string): Promise<unknown> {
    return await this.requestJson<unknown>(`/graphs/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
  }

  async register(username: string, password: string): Promise<BonkoAuthResponse> {
    return await this.requestJson<BonkoAuthResponse>('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  }

  async login(username: string, password: string): Promise<BonkoAuthResponse> {
    return await this.requestJson<BonkoAuthResponse>('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  }

  async logout(): Promise<void> {
    const response = await this.fetchImpl(`${this.baseUrl}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: this.headers(),
    });
    if (!response.ok && response.status !== 401) {
      throw await parseErrorResponse(response);
    }
  }

  async getMe(): Promise<BonkoMeResponse> {
    return await this.requestJson<BonkoMeResponse>('/me', { method: 'GET' });
  }

  async getCompany(): Promise<CompanyProfile> {
    return await this.requestJson<CompanyProfile>('/me/company', { method: 'GET' });
  }

  async putCompany(profile: CompanyProfile): Promise<CompanyProfile> {
    return await this.requestJson<CompanyProfile>('/me/company', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
  }

  async patchCompany(patch: Partial<CompanyProfile>): Promise<CompanyProfile> {
    return await this.requestJson<CompanyProfile>('/me/company', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  }

  async uploadDocument(file: Blob & { readonly name?: string }, filename?: string): Promise<UploadedDocument> {
    const name = (filename ?? file.name ?? 'document').trim() || 'document';
    const response = await this.fetchImpl(
      `${this.baseUrl}/documents?name=${encodeURIComponent(name)}`,
      {
        method: 'POST',
        credentials: 'include',
        headers: this.headers({
          'Content-Type': 'application/octet-stream',
        }),
        body: file,
      },
    );
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return (await response.json()) as UploadedDocument;
  }

  async deleteDocument(id: string): Promise<void> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/documents/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        credentials: 'include',
        headers: this.headers(),
      },
    );
    if (!response.ok && response.status !== 404) {
      throw await parseErrorResponse(response);
    }
  }
}
