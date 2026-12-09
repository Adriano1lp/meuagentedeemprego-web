import { describe, expect, it, vi } from 'vitest';

import { ApiError, createApiClient } from '../api/client';
import {
  COVER_LETTER_BAD_REQUEST,
  COVER_LETTER_COMPANY_REQUIRED,
  COVER_LETTER_FAILED,
  COVER_LETTER_LOGIN_REQUIRED,
  COVER_LETTER_OBJECT_URL_REVOKE_DELAY_MS,
  COVER_LETTER_PATH,
  COVER_LETTER_QUOTA,
  COVER_LETTER_SESSION_EXPIRED,
  coverLetterCompanyToSend,
  coverLetterDownloadFileName,
  coverLetterErrorLeaksInternals,
  coverLetterFileName,
  isCoverLetterCompanyTooLongError,
  isCoverLetterCvContextError,
  isCoverLetterEmptyCompanyError,
  limitCoverLetterCompanyInput,
  parseCoverLetterResponse,
  triggerCoverLetterDownload,
} from '../api/coverLetter';

const letterBody = {
  texto_resposta: 'Ola, Acme.\n\nSegue minha candidatura.',
  pdf_url: '/users/me/files/carta-acme.pdf',
  user_id: 'user-1',
};

describe('parseCoverLetterResponse', () => {
  it('preserva quebras de linha e aceita pdf_url relativo', () => {
    const parsed = parseCoverLetterResponse(letterBody);
    expect(parsed.texto_resposta).toBe('Ola, Acme.\n\nSegue minha candidatura.');
    expect(parsed.pdf_url).toBe('/users/me/files/carta-acme.pdf');
    expect(parsed.user_id).toBe('user-1');
    expect(coverLetterFileName(parsed.pdf_url)).toBe('carta-acme.pdf');
  });

  it('resolve nome do PDF em URL absoluta sem levar query nem token', () => {
    expect(
      coverLetterFileName(
        'https://cdn.evil.test/users/me/files/carta-acme.pdf?token=jwt-abc',
      ),
    ).toBe('carta-acme.pdf');
    expect(
      coverLetterFileName('users/me/files/carta-acme.pdf'),
    ).toBe('carta-acme.pdf');
  });
});

describe('classificacao do 400 da carta', () => {
  it('separa empresa vazia de curriculo sem embeddings ou contexto', () => {
    const emptyCompany = {
      status: 400,
      body: { detail: 'Nome da empresa nao pode ser vazio' },
    };
    const missingEmbeddings = {
      status: 400,
      body: {
        detail:
          'Curriculo nao esta pronto para analise. Embeddings do usuario nao encontrados.',
      },
    };
    const missingContext = {
      status: 400,
      body: {
        detail:
          'Nao foi possivel carregar o contexto do candidato para este usuario.',
      },
    };

    expect(isCoverLetterEmptyCompanyError(emptyCompany)).toBe(true);
    expect(isCoverLetterCompanyTooLongError(emptyCompany)).toBe(false);
    expect(isCoverLetterCvContextError(emptyCompany)).toBe(false);
    expect(isCoverLetterCvContextError(missingEmbeddings)).toBe(true);
    expect(isCoverLetterCvContextError(missingContext)).toBe(true);
    expect(isCoverLetterCvContextError({ status: 400, body: { detail: 'outro' } })).toBe(
      false,
    );
  });

  it('empresa longa é validação e 5xx nunca vira aviso de currículo', () => {
    const pydantic = {
      status: 400,
      body: {
        detail: [
          {
            type: 'string_too_long',
            loc: ['body', 'empresa'],
            msg: 'String should have at most 100 characters',
            input: 'NAO-EXIBIR',
            ctx: { max_length: 100 },
          },
        ],
      },
    };
    const portuguese = {
      status: 400,
      body: { detail: 'A empresa pode ter no maximo 100 caracteres' },
    };
    const server = {
      status: 500,
      body: {
        detail:
          'Curriculo nao esta pronto. Embeddings do usuario nao encontrados. Nome da empresa nao pode ser vazio.',
      },
    };
    const offline = { status: 0, body: null };

    expect(isCoverLetterCompanyTooLongError(pydantic)).toBe(true);
    expect(isCoverLetterCvContextError(pydantic)).toBe(false);
    expect(isCoverLetterCompanyTooLongError(portuguese)).toBe(true);
    expect(isCoverLetterCvContextError(portuguese)).toBe(false);
    expect(isCoverLetterCvContextError(server)).toBe(false);
    expect(isCoverLetterEmptyCompanyError(server)).toBe(false);
    expect(isCoverLetterCompanyTooLongError(server)).toBe(false);
    expect(isCoverLetterCvContextError(offline)).toBe(false);
    expect(isCoverLetterEmptyCompanyError(offline)).toBe(false);
  });
});

describe('empresa enviada e nome do arquivo', () => {
  it('corta em 100 no campo e no POST', () => {
    expect(limitCoverLetterCompanyInput('A'.repeat(150))).toBe('A'.repeat(100));
    expect(limitCoverLetterCompanyInput(`  ${'B'.repeat(50)}  `)).toBe(
      `  ${'B'.repeat(50)}  `,
    );
    expect(coverLetterCompanyToSend('A'.repeat(150))).toBe('A'.repeat(100));
    expect(coverLetterCompanyToSend(`  ${'C'.repeat(150)}`)).toBe('C'.repeat(98));
    expect(coverLetterCompanyToSend('  Acme  ')).toBe('Acme');
  });

  it('monta o arquivo com a empresa e sem caractere inválido', () => {
    expect(coverLetterDownloadFileName('Acme')).toBe(
      'Carta de apresentação para Acme.pdf',
    );
    const hostile = coverLetterDownloadFileName('Acme/Beta: <b>x</b>');
    expect(hostile).toBe('Carta de apresentação para AcmeBeta bxb.pdf');
    expect(hostile).not.toMatch(/[<>:"/\\|?*\u0000-\u001F]/);
    expect(coverLetterDownloadFileName('///')).toBe('carta.pdf');
    expect(coverLetterDownloadFileName('...')).toBe('carta.pdf');
  });

  it('revoga a object URL só depois do clique', () => {
    const order: string[] = [];
    const scheduled: { run: (() => void) | null } = { run: null };
    const pdf = new TextEncoder().encode('%PDF-1.4\ncarta');
    const bytes = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength);

    triggerCoverLetterDownload(bytes, 'Carta de apresentação para Acme.pdf', {
      createObjectUrl: () => 'blob:carta',
      clickAnchor: (anchor) => {
        order.push('click');
        expect(anchor.download).toBe('Carta de apresentação para Acme.pdf');
        expect(order).not.toContain('revoke');
      },
      revokeObjectUrl: (url) => {
        order.push('revoke');
        expect(url).toBe('blob:carta');
      },
      scheduleRevoke: (run) => {
        order.push('schedule');
        scheduled.run = run;
      },
    });

    expect(order).toEqual(['click', 'schedule']);
    if (!scheduled.run) {
      throw new Error('revoke nao foi agendado');
    }
    scheduled.run();
    expect(order).toEqual(['click', 'schedule', 'revoke']);
    expect(document.body.querySelector('a')).toBeNull();
  });

  it('o revoke padrão não corre no mesmo turno do clique', () => {
    vi.useFakeTimers();
    try {
      const order: string[] = [];
      const pdf = new TextEncoder().encode('%PDF-1.4\ncarta');
      const bytes = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength);
      triggerCoverLetterDownload(bytes, 'Acme.pdf', {
        createObjectUrl: () => 'blob:adiado',
        clickAnchor: () => {
          order.push('click');
        },
        revokeObjectUrl: () => {
          order.push('revoke');
        },
      });
      expect(order).toEqual(['click']);
      expect(document.body.querySelector('a[download]')).not.toBeNull();
      vi.advanceTimersByTime(COVER_LETTER_OBJECT_URL_REVOKE_DELAY_MS - 1);
      expect(order).toEqual(['click']);
      vi.advanceTimersByTime(1);
      expect(order).toEqual(['click', 'revoke']);
      expect(document.body.querySelector('a[download]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('api.createCoverLetter', () => {
  it('POST /users/me/cover-letter envia Bearer e nunca X-User-Id', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(`https://api.example.test${COVER_LETTER_PATH}`);
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ empresa: 'Acme' });
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer jwt-memoria');
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(headers.get('X-User-Id')).toBeNull();
      expect(headers.get('x-user-id')).toBeNull();
      return new Response(JSON.stringify(letterBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const api = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl,
      getToken: () => 'jwt-memoria',
    });

    const result = await api.createCoverLetter('  Acme  ');
    expect(result.texto_resposta).toContain('\n\n');
    expect(result.user_id).toBe('user-1');
    expect(fetchImpl).toHaveBeenCalledOnce();

    const longFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ empresa: 'D'.repeat(100) });
      return new Response(JSON.stringify(letterBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const longApi = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl: longFetch,
      getToken: () => 'jwt-memoria',
    });
    await longApi.createCoverLetter('D'.repeat(150));
    expect(longFetch).toHaveBeenCalledOnce();
  });

  it('sem JWT ou empresa vazia nao chama a API', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('nao deveria chamar fetch');
    });

    for (const token of [null, '', '   ']) {
      const api = createApiClient({
        baseUrl: 'https://api.example.test',
        fetchImpl,
        getToken: () => token,
      });
      await expect(api.createCoverLetter('Acme')).rejects.toMatchObject({
        status: 401,
        message: COVER_LETTER_LOGIN_REQUIRED,
      });
    }

    const api = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl,
      getToken: () => 'jwt-memoria',
    });
    for (const empresa of ['', '   ']) {
      await expect(api.createCoverLetter(empresa)).rejects.toMatchObject({
        status: 400,
        message: COVER_LETTER_COMPANY_REQUIRED,
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('401, 400, 5xx e rede nao vazam path, URL ou token', async () => {
    const unauthorized = createApiClient({
      baseUrl: 'https://meu-agente-de-emprego.onrender.com',
      fetchImpl: vi.fn(async () => {
        return new Response(
          JSON.stringify({
            detail: 'Header Authorization obrigatorio Bearer jwt-abc',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }),
      getToken: () => 'jwt-should-not-leak',
    });
    await expect(unauthorized.createCoverLetter('Acme')).rejects.toMatchObject({
      status: 401,
      message: COVER_LETTER_SESSION_EXPIRED,
    });

    const badRequest = createApiClient({
      baseUrl: 'https://meu-agente-de-emprego.onrender.com',
      fetchImpl: vi.fn(async () => {
        return new Response(
          JSON.stringify({
            detail: 'empresa vazia em POST /users/me/cover-letter',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }),
      getToken: () => 'jwt-should-not-leak',
    });
    try {
      await badRequest.createCoverLetter('Acme');
      throw new Error('esperava ApiError');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.status).toBe(400);
      expect(apiError.message).toBe(COVER_LETTER_BAD_REQUEST);
      expect(coverLetterErrorLeaksInternals(apiError.message)).toBe(false);
    }

    const server = createApiClient({
      baseUrl: 'https://meu-agente-de-emprego.onrender.com',
      fetchImpl: vi.fn(async () => {
        return new Response(
          JSON.stringify({
            detail:
              'File "/app/main.py", line 9, in cover_letter GET /users/me/cover-letter',
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }),
      getToken: () => 'jwt-should-not-leak',
    });
    await expect(server.createCoverLetter('Acme')).rejects.toMatchObject({
      status: 500,
      message: COVER_LETTER_FAILED,
    });

    const offline = createApiClient({
      baseUrl: 'https://meu-agente-de-emprego.onrender.com',
      fetchImpl: vi.fn(async () => {
        throw new TypeError(
          'Failed to fetch https://meu-agente-de-emprego.onrender.com/users/me/cover-letter',
        );
      }),
      getToken: () => 'jwt-memoria',
    });
    try {
      await offline.createCoverLetter('Acme');
      throw new Error('esperava ApiError');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.message).toBe(COVER_LETTER_FAILED);
      expect(apiError.message).not.toContain('onrender.com');
      expect(coverLetterErrorLeaksInternals(apiError.message)).toBe(false);
    }
  });

  it('402 e 429 viram limite sem mensagem de pagamento', async () => {
    for (const status of [402, 429]) {
      const api = createApiClient({
        baseUrl: 'https://api.example.test',
        fetchImpl: vi.fn(async () => {
          return new Response(
            JSON.stringify({
              detail: {
                code: 'SUBSCRIPTION_REQUIRED',
                message:
                  'Assine o plano Essencial em https://billing.example/checkout',
              },
            }),
            { status, headers: { 'Content-Type': 'application/json' } },
          );
        }),
        getToken: () => 'jwt-memoria',
      });
      try {
        await api.createCoverLetter('Acme');
        throw new Error('esperava ApiError');
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        const apiError = error as ApiError;
        expect(apiError.status).toBe(status);
        expect(apiError.message).toBe(COVER_LETTER_QUOTA);
        expect(apiError.message.toLowerCase()).not.toContain('assine');
        expect(apiError.message.toLowerCase()).not.toContain('checkout');
        expect(coverLetterErrorLeaksInternals(apiError.message)).toBe(false);
      }
    }
  });

  it('403 OUTDATED continua com detail.code para o ConsentGate', async () => {
    const onOutdated = vi.fn();
    const api = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl: vi.fn(async () => {
        return new Response(
          JSON.stringify({
            detail: {
              code: 'PRIVACY_OUTDATED',
              message:
                'Politica de privacidade desatualizada. Reaceite a versao vigente.',
            },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }),
      getToken: () => 'jwt-memoria',
      onOutdated,
    });

    await expect(api.createCoverLetter('Acme')).rejects.toMatchObject({
      status: 403,
      outdated: { code: 'PRIVACY_OUTDATED' },
    });
    expect(onOutdated).toHaveBeenCalledOnce();
  });

  it('baixa o PDF pela base configurada, com Bearer, sem token na URL', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\ncarta');
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe(
        'https://api.example.test/users/me/files/carta-acme.pdf',
      );
      expect(url).not.toContain('token');
      expect(url).not.toContain('jwt-memoria');
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer jwt-memoria');
      expect(headers.get('X-User-Id')).toBeNull();
      return new Response(pdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    });

    const api = createApiClient({
      baseUrl: 'https://api.example.test/',
      fetchImpl,
      getToken: () => 'jwt-memoria',
    });
    const fileName = coverLetterFileName(
      'https://cdn.evil.test/users/me/files/carta-acme.pdf?access_token=jwt-memoria',
    );
    expect(fileName).toBe('carta-acme.pdf');
    const body = await api.downloadUserFile(fileName!);
    expect(new TextDecoder().decode(body).startsWith('%PDF')).toBe(true);
  });
});
