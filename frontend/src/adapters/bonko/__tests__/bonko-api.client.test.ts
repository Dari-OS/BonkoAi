import { describe, expect, it, vi } from 'vitest';
import { BonkoApiClient, BonkoApiError, type CompanyProfile } from '../index';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('BonkoApiClient', () => {
  it('registers, logs in, logs out, and attaches bearer token', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { user: { id: 1, username: 'ada', created_at: 100 }, token: 'tok-1', expires_at: 200 },
          201,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          user: { id: 1, username: 'ada', created_at: 100 },
          company: { name: 'Alpha', stage: 'planned' },
          creation_graph: 'gruendung_einzelunternehmen',
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    let token: string | null = null;
    const client = new BonkoApiClient({
      baseUrl: '/bonko',
      getToken: () => token,
      fetchImpl: fetchMock,
    });

    const reg = await client.register('ada', 'a long password');
    expect(reg.user.username).toBe('ada');
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/bonko/auth/register',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );

    token = reg.token;
    const me = await client.getMe();
    expect(me.creation_graph).toBe('gruendung_einzelunternehmen');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/bonko/me',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer tok-1' }),
      }),
    );

    await client.logout();
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/bonko/auth/logout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('lists graphs and patches or puts company profile', async () => {
    const emptyProfile: CompanyProfile = {
      name: 'Alpha Webdesign',
      owner: null,
      legal_form: 'Einzelunternehmen',
      stage: 'planned',
      activity: 'Webdesign',
      trade: null,
      trade_kind: 'Freies Gewerbe',
      industry: null,
      founded_on: null,
      address: null,
      state: 'Wien',
      insurance: null,
      tax_number: null,
      vat_id: null,
      small_business: true,
      register_number: null,
      gisa_number: null,
      employees: 0,
      notes: null,
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse([
          {
            id: 'gruendung_einzelunternehmen',
            start: 's0_start',
            title: 'Gründung',
            steps: 44,
            creates_company: true,
          },
        ]),
      )
      .mockResolvedValueOnce(jsonResponse(emptyProfile))
      .mockResolvedValueOnce(jsonResponse(emptyProfile));

    const client = new BonkoApiClient({ baseUrl: '/bonko', fetchImpl: fetchMock });
    const graphs = await client.listGraphs();
    expect(graphs).toHaveLength(1);
    expect(graphs[0]?.creates_company).toBe(true);

    const patched = await client.patchCompany({ state: 'Wien', small_business: true });
    expect(patched.state).toBe('Wien');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/bonko/me/company',
      expect.objectContaining({ method: 'PATCH' }),
    );

    const replaced = await client.putCompany(emptyProfile);
    expect(replaced.name).toBe('Alpha Webdesign');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/bonko/me/company',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('uploads documents with raw body, parses plain-text refusals, and deletes by id', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ id: 'doc_1', name: 'beleg.pdf', format: 'pdf', bytes: 2048 }, 201),
      )
      .mockResolvedValueOnce(
        new Response('this PDF has no readable text layer', { status: 422 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = new BonkoApiClient({ baseUrl: '/bonko', fetchImpl: fetchMock });
    const file = new File(['hello'], 'beleg.pdf', { type: 'application/pdf' });
    const uploaded = await client.uploadDocument(file);
    expect(uploaded).toEqual({ id: 'doc_1', name: 'beleg.pdf', format: 'pdf', bytes: 2048 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/bonko/documents?name=beleg.pdf',
      expect.objectContaining({ method: 'POST', body: file }),
    );

    const bad = new File(['scan'], 'scan.pdf', { type: 'application/pdf' });
    await expect(client.uploadDocument(bad)).rejects.toMatchObject({
      name: 'BonkoApiError',
      status: 422,
      code: 'unprocessable_entity',
      message: 'this PDF has no readable text layer',
    } satisfies Partial<BonkoApiError>);

    await client.deleteDocument('doc_1');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      '/bonko/documents/doc_1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
