import {
  BILLING_CHECKOUT_PATH,
  BILLING_ME_PATH,
  BILLING_READ_FAILED,
  BILLING_SESSION_EXPIRED,
  CHECKOUT_START_FAILED,
  isAbortError,
  parseBillingMe,
  parseCheckoutResponse,
  type BillingMe,
  type CheckoutRedirect,
} from './billing';
import {
  buildConsentRequest,
  buildRegisterConsentFields,
  CURRENT_PRIVACY_VERSION,
  CURRENT_TERMS_VERSION,
  type LegalDocId,
} from '../legal/versions';
import {
  COVER_LETTER_COMPANY_REQUIRED,
  COVER_LETTER_FAILED,
  COVER_LETTER_LOGIN_REQUIRED,
  COVER_LETTER_PATH,
  coverLetterCompanyToSend,
  parseCoverLetterResponse,
  safeCoverLetterErrorMessage,
} from './coverLetter';
import {
  CV_OFFLINE,
  CV_UNAVAILABLE,
  cvFailureMessage,
  isSuccessfulRebuildBody,
  mentionsRawUnavailable,
  parseRebuildEmbeddingsResponse,
  parseUploadCvResponse,
  type CvOperation,
} from './cv';
import {
  DELETE_ACCOUNT_BODY,
  DELETE_FAILED,
  DELETE_LOGIN_REQUIRED,
  EXPORT_FAILED,
  EXPORT_LOGIN_REQUIRED,
  EXPORT_PATH,
  parseDeleteAccountResponse,
  parseUserDataExport,
  safeDeleteErrorMessage,
  safeExportErrorMessage,
} from './lgpd';
import { parseOutdatedResponse, type OutdatedDetail } from './outdated';
import {
  buildGapHistoryPath,
  HISTORY_LOAD_FAILED,
  HISTORY_LOGIN_REQUIRED,
  parseGapHistoryResponse,
  safeHistoryErrorMessage,
  type GapHistoryQuery,
} from './history';
import { parseProcessarResponse } from './processar';
import {
  CURRENT_USER_PATH,
  parseCurrentUser,
  PROFILE_LOAD_FAILED,
  PROFILE_LOGIN_REQUIRED,
  safeProfileErrorMessage,
} from './profile';
import { parseQuotaResponse } from './quota';
import { parseUserStatus } from './status';
import {
  CV_FORM_INVALID,
  CV_FORM_OFFLINE,
  CV_FORM_SESSION,
  CV_FORM_TOO_LARGE,
  CV_FORM_UNAVAILABLE,
  CV_STRUCTURED_PATH,
  parseStructuredCvRead,
  parseStructuredCvWrite,
  payloadExceedsLimit,
} from './structuredCv';
import {
  COOKIE_SESSION,
  CSRF_HEADER,
  cookieSessionInit,
  isCookieSessionPath,
} from './sessionHttp';
import { bearerHeaders, extractAccessToken } from './token';
import type {
  AuthResponse,
  CoverLetterResponse,
  CurrentUser,
  DeleteAccountResult,
  GapHistoryResponse,
  ProcessarRequest,
  ProcessarResponse,
  QuotaDetail,
  CvEstruturadoCreate,
  CvEstruturadoFormSource,
  CvEstruturadoUpdate,
  CvEstruturadoWritePublic,
  RebuildEmbeddingsResponse,
  RegisterPayload,
  UploadCvResponse,
  User,
  UserDataExport,
  UserStatus,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly outdated: OutdatedDetail | null;
  readonly quota: QuotaDetail | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    body: unknown,
    message: string,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.outdated = parseOutdatedResponse(status, body);
    this.quota = parseQuotaResponse(status, body);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type ApiClientOptions = {
  baseUrl: string;
  fetchImpl?: FetchLike;
  getToken: () => string | null;
  onOutdated?: (detail: OutdatedDetail) => void;
  /** Um refresh single-flight. true quando há access novo na memória. */
  refreshSession?: () => Promise<boolean>;
  /** Refresh falhou ou a chamada autenticada repetiu 401. */
  onSessionExpired?: () => void;
};

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function extractedErrorText(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail.trim()) {
      return detail;
    }
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim()) {
        return message;
      }
    }
  }
  if (typeof body === 'string' && body.trim()) {
    return body;
  }
  return null;
}

function errorMessage(status: number, body: unknown): string {
  const extracted = extractedErrorText(body);
  if (extracted && mentionsRawUnavailable(extracted)) {
    return CV_UNAVAILABLE;
  }
  if (extracted) {
    return extracted;
  }
  if (status === 402) {
    return 'Cota mensal esgotada.';
  }
  if (status === 400) {
    return 'Não foi possível processar o pedido.';
  }
  if (status >= 500) {
    return 'Não foi possível concluir agora.';
  }
  return 'Não foi possível concluir agora.';
}

function internalErrorDetail(body: unknown): string | null {
  if (typeof body === 'string' && body.trim()) {
    return body;
  }
  if (!body || typeof body !== 'object') {
    return null;
  }
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === 'string' && detail.trim()) {
    return detail;
  }
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  }
  return null;
}

/** Acima disso, ou se o valor não for um prazo válido, o retry fica liberado. */
export const RETRY_AFTER_MAX_SECONDS = 3600;

export function clampRetryAfterSeconds(seconds: number | null): number | null {
  if (
    seconds === null ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    seconds > RETRY_AFTER_MAX_SECONDS
  ) {
    return null;
  }
  return Math.ceil(seconds);
}

function retryAfterSeconds(response: Response): number | null {
  if (response.status !== 429) {
    return null;
  }
  const raw = response.headers.get('Retry-After')?.trim();
  if (!raw) {
    return null;
  }
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber)) {
    return clampRetryAfterSeconds(asNumber);
  }
  const when = Date.parse(raw);
  if (Number.isNaN(when)) {
    return null;
  }
  return clampRetryAfterSeconds(Math.ceil((when - Date.now()) / 1000));
}

function rethrowCvFailure(operation: CvOperation, error: unknown): never {
  if (error instanceof ApiError) {
    const message = cvFailureMessage(
      operation,
      error.status,
      internalErrorDetail(error.body),
    );
    if (error.outdated) {
      throw new ApiError(error.status, error.body, message);
    }
    throw new ApiError(error.status, null, message);
  }
  throw new ApiError(0, null, CV_OFFLINE);
}

export type RegisterInput = {
  displayName: string;
  email: string;
  password: string;
  termsAccepted?: boolean;
  privacyAccepted?: boolean;
};

/** So envia true quando a UI passa true explicito. Omitido ou false → false (API 400). */
export function buildRegisterPayload(input: RegisterInput): RegisterPayload {
  return {
    display_name: input.displayName,
    email: input.email,
    password: input.password,
    ...buildRegisterConsentFields({
      termsAccepted: input.termsAccepted === true,
      privacyAccepted: input.privacyAccepted === true,
    }),
  };
}

export function createApiClient(options: ApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request(
    path: string,
    init: RequestInit & {
      parse?: 'json' | 'text' | 'bytes';
      cookieSession?: boolean;
      authRetried?: boolean;
    } = {},
  ): Promise<unknown> {
    const {
      parse = 'json',
      headers: initHeaders,
      cookieSession = false,
      authRetried = false,
      ...rest
    } = init;
    const headers = new Headers(initHeaders);
    const token = cookieSession ? null : options.getToken();
    const auth = bearerHeaders(token);
    if (auth.Authorization) {
      headers.set('Authorization', auth.Authorization);
    }
    if (!headers.has('Accept')) {
      headers.set(
        'Accept',
        parse === 'text'
          ? 'text/markdown, text/plain, */*'
          : parse === 'bytes'
            ? 'application/pdf, application/octet-stream, */*'
            : 'application/json',
      );
    }

    const targetUrl = joinUrl(options.baseUrl, path);
    const session =
      cookieSession && isCookieSessionPath(path)
        ? cookieSessionInit(targetUrl, options.baseUrl)
        : null;
    if (cookieSession && !session) {
      throw new ApiError(0, null, 'Não foi possível concluir agora.');
    }
    if (session) {
      headers.set(CSRF_HEADER, session.csrf);
    }
    if (headers.has('X-MAE-Client')) {
      headers.delete('X-MAE-Client');
    }

    let response: Response;
    try {
      response = await fetchImpl(targetUrl, {
        ...rest,
        credentials: session ? 'include' : 'omit',
        headers,
      });
    } catch (cause) {
      const aborted =
        rest.signal?.aborted === true || isAbortError(cause);
      if (aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      throw new ApiError(
        0,
        null,
        'Não foi possível concluir agora.',
      );
    }

    if (
      response.status === 401 &&
      !authRetried &&
      !cookieSession &&
      !isCookieSessionPath(path) &&
      options.refreshSession
    ) {
      let refreshed = false;
      try {
        refreshed = await options.refreshSession();
      } catch {
        refreshed = false;
      }
      if (refreshed) {
        return request(path, { ...init, authRetried: true });
      }
      options.onSessionExpired?.();
    } else if (response.status === 401 && authRetried) {
      options.onSessionExpired?.();
    }

    if (parse === 'text') {
      if (!response.ok) {
        const body = await readBody(response);
        const error = new ApiError(
          response.status,
          body,
          errorMessage(response.status, body),
          retryAfterSeconds(response),
        );
        if (error.outdated) {
          options.onOutdated?.(error.outdated);
        }
        throw error;
      }
      const markdown = await response.text();
      if (!markdown.trim()) {
        throw new ApiError(response.status, markdown, 'Documento legal vazio');
      }
      return markdown;
    }

    if (parse === 'bytes') {
      if (!response.ok) {
        const body = await readBody(response);
        const error = new ApiError(
          response.status,
          body,
          errorMessage(response.status, body),
          retryAfterSeconds(response),
        );
        if (error.outdated) {
          options.onOutdated?.(error.outdated);
        }
        throw error;
      }
      return response.arrayBuffer();
    }

    const body = await readBody(response);
    if (!response.ok) {
      const error = new ApiError(
        response.status,
        body,
        errorMessage(response.status, body),
        retryAfterSeconds(response),
      );
      if (error.outdated) {
        options.onOutdated?.(error.outdated);
      }
      throw error;
    }
    return body;
  }

  function structuredCvStatusMessage(status: number): string {
    if (status === 413) {
      return CV_FORM_TOO_LARGE;
    }
    if (status === 401 || status === 403) {
      return CV_FORM_SESSION;
    }
    if (status === 429) {
      return CV_FORM_UNAVAILABLE;
    }
    if (status === 0) {
      return CV_FORM_OFFLINE;
    }
    return CV_FORM_UNAVAILABLE;
  }

  function rethrowStructuredCv(error: unknown): never {
    if (error instanceof ApiError && error.outdated) {
      throw error;
    }
    if (error instanceof ApiError && error.status === 422) {
      throw new ApiError(422, error.body, CV_FORM_INVALID, null);
    }
    if (error instanceof ApiError) {
      throw new ApiError(
        error.status,
        null,
        structuredCvStatusMessage(error.status),
        error.retryAfterSeconds,
      );
    }
    throw new ApiError(0, null, CV_FORM_OFFLINE);
  }

  async function writeStructuredCv(
    method: 'POST' | 'PUT',
    payload: CvEstruturadoCreate | CvEstruturadoUpdate,
  ): Promise<CvEstruturadoWritePublic> {
    const token = options.getToken();
    if (!token || !token.trim()) {
      throw new ApiError(401, null, CV_FORM_SESSION);
    }
    if (payloadExceedsLimit(payload)) {
      throw new ApiError(413, null, CV_FORM_TOO_LARGE);
    }
    let body: unknown;
    try {
      body = await request(CV_STRUCTURED_PATH, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      rethrowStructuredCv(error);
    }
    try {
      return parseStructuredCvWrite(body);
    } catch {
      throw new ApiError(200, null, CV_FORM_UNAVAILABLE);
    }
  }

  return {
    async register(input: RegisterInput): Promise<AuthResponse> {
      const payload = buildRegisterPayload(input);
      const body = await request('/auth/register', {
        method: 'POST',
        cookieSession: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, session: COOKIE_SESSION }),
      });
      return assertAuthResponse(body);
    },

    async login(input: { email: string; password: string }): Promise<AuthResponse> {
      const body = await request('/auth/login', {
        method: 'POST',
        cookieSession: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: input.email,
          password: input.password,
          session: COOKIE_SESSION,
        }),
      });
      return assertAuthResponse(body);
    },

    async me(): Promise<User> {
      const body = await request('/auth/me', { method: 'GET' });
      if (!body || typeof body !== 'object') {
        throw new ApiError(200, body, 'Não foi possível ler a resposta.');
      }
      return body as User;
    },

    async getCurrentUser(): Promise<CurrentUser> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, PROFILE_LOGIN_REQUIRED);
      }

      try {
        const body = await request(CURRENT_USER_PATH, { method: 'GET' });
        return parseCurrentUser(body);
      } catch (error) {
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.body,
            safeProfileErrorMessage(error),
          );
        }
        throw new ApiError(0, null, PROFILE_LOAD_FAILED);
      }
    },

    async fetchLegal(doc: LegalDocId, version?: string): Promise<string> {
      const resolved =
        version ??
        (doc === 'terms' ? CURRENT_TERMS_VERSION : CURRENT_PRIVACY_VERSION);
      const markdown = await request(
        `/legal/${doc}?version=${encodeURIComponent(resolved)}`,
        { method: 'GET', parse: 'text' },
      );
      return String(markdown);
    },

    async acceptConsent(doc: LegalDocId, version?: string): Promise<unknown> {
      return request('/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildConsentRequest(doc, version)),
      });
    },

    async startCheckout(): Promise<CheckoutRedirect> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, BILLING_SESSION_EXPIRED);
      }
      try {
        const body = await request(BILLING_CHECKOUT_PATH, { method: 'POST' });
        return parseCheckoutResponse(body);
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError && error.status === 401) {
          throw new ApiError(401, null, BILLING_SESSION_EXPIRED);
        }
        const status = error instanceof ApiError ? error.status : 0;
        throw new ApiError(status, null, CHECKOUT_START_FAILED);
      }
    },

    async getBillingMe(signal?: AbortSignal): Promise<BillingMe> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, BILLING_SESSION_EXPIRED);
      }
      try {
        const body = await request(BILLING_ME_PATH, { method: 'GET', signal });
        return parseBillingMe(body);
      } catch (error) {
        if (isAbortError(error)) {
          throw error;
        }
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError && error.status === 401) {
          throw new ApiError(401, null, BILLING_SESSION_EXPIRED);
        }
        const status = error instanceof ApiError ? error.status : 0;
        throw new ApiError(status, null, BILLING_READ_FAILED);
      }
    },

    async getStatus(): Promise<UserStatus> {
      const body = await request('/users/me/status', { method: 'GET' });
      try {
        return parseUserStatus(body);
      } catch {
        throw new ApiError(200, body, 'Não foi possível ler o status.');
      }
    },

    async uploadCv(file: File): Promise<UploadCvResponse> {
      const form = new FormData();
      form.append('file', file, file.name);
      let body: unknown;
      try {
        body = await request('/users/me/upload-cv', {
          method: 'POST',
          body: form,
        });
      } catch (error) {
        rethrowCvFailure('upload', error);
      }
      try {
        return parseUploadCvResponse(body);
      } catch {
        throw new ApiError(200, null, CV_UNAVAILABLE);
      }
    },

    async rebuildEmbeddings(): Promise<RebuildEmbeddingsResponse> {
      let body: unknown;
      try {
        body = await request('/users/me/rebuild-embeddings', {
          method: 'POST',
        });
      } catch (error) {
        rethrowCvFailure('rebuild', error);
      }
      let parsed: RebuildEmbeddingsResponse;
      try {
        parsed = parseRebuildEmbeddingsResponse(body);
      } catch {
        throw new ApiError(200, null, CV_UNAVAILABLE);
      }
      if (!isSuccessfulRebuildBody(body)) {
        throw new ApiError(200, null, CV_UNAVAILABLE);
      }
      return parsed;
    },

    async getStructuredCv(): Promise<CvEstruturadoFormSource> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, CV_FORM_SESSION);
      }
      let body: unknown;
      try {
        body = await request(CV_STRUCTURED_PATH, { method: 'GET' });
      } catch (error) {
        rethrowStructuredCv(error);
      }
      try {
        return parseStructuredCvRead(body);
      } catch {
        throw new ApiError(200, null, CV_FORM_UNAVAILABLE);
      }
    },

    async createStructuredCv(
      payload: CvEstruturadoCreate,
    ): Promise<CvEstruturadoWritePublic> {
      return writeStructuredCv('POST', payload);
    },

    async updateStructuredCv(
      payload: CvEstruturadoUpdate,
    ): Promise<CvEstruturadoWritePublic> {
      return writeStructuredCv('PUT', payload);
    },

    async processar(texto: string): Promise<ProcessarResponse> {
      const payload: ProcessarRequest = { texto };
      const body = await request('/processar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      try {
        return parseProcessarResponse(body);
      } catch {
        throw new ApiError(200, body, 'Não foi possível ler a análise.');
      }
    },

    async getGapHistory(
      query: GapHistoryQuery = {},
    ): Promise<GapHistoryResponse> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, HISTORY_LOGIN_REQUIRED);
      }

      try {
        const body = await request(buildGapHistoryPath(query), {
          method: 'GET',
        });
        return parseGapHistoryResponse(body);
      } catch (error) {
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.body,
            safeHistoryErrorMessage(error),
          );
        }
        throw new ApiError(0, null, HISTORY_LOAD_FAILED);
      }
    },

    async createCoverLetter(empresa: string): Promise<CoverLetterResponse> {
      const company = coverLetterCompanyToSend(empresa);
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, COVER_LETTER_LOGIN_REQUIRED);
      }
      if (!company) {
        throw new ApiError(400, null, COVER_LETTER_COMPANY_REQUIRED);
      }

      try {
        const body = await request(COVER_LETTER_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ empresa: company }),
        });
        return parseCoverLetterResponse(body);
      } catch (error) {
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.body,
            safeCoverLetterErrorMessage(error),
          );
        }
        throw new ApiError(0, null, COVER_LETTER_FAILED);
      }
    },

    async exportMyData(): Promise<UserDataExport> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, EXPORT_LOGIN_REQUIRED);
      }

      try {
        const body = await request(EXPORT_PATH, { method: 'GET' });
        return parseUserDataExport(body);
      } catch (error) {
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.body,
            safeExportErrorMessage(error),
          );
        }
        throw new ApiError(0, null, EXPORT_FAILED);
      }
    },

    async deleteMyAccount(): Promise<DeleteAccountResult> {
      const token = options.getToken();
      if (!token || !token.trim()) {
        throw new ApiError(401, null, DELETE_LOGIN_REQUIRED);
      }

      try {
        const body = await request(CURRENT_USER_PATH, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(DELETE_ACCOUNT_BODY),
        });
        return parseDeleteAccountResponse(body);
      } catch (error) {
        if (error instanceof ApiError && error.outdated) {
          throw error;
        }
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status,
            error.body,
            safeDeleteErrorMessage(error),
          );
        }
        throw new ApiError(0, null, DELETE_FAILED);
      }
    },

    async downloadUserFile(fileName: string): Promise<ArrayBuffer> {
      const safeName = fileName.split('/').pop()?.trim() || fileName;
      if (!safeName) {
        throw new ApiError(400, null, 'Nome de arquivo inválido.');
      }
      const body = await request(
        `/users/me/files/${encodeURIComponent(safeName)}`,
        { method: 'GET', parse: 'bytes' },
      );
      if (!(body instanceof ArrayBuffer)) {
        throw new ApiError(200, body, 'Arquivo em formato inválido.');
      }
      return body;
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

function assertAuthResponse(body: unknown): AuthResponse {
  const token = extractAccessToken(body);
  if (!token || !body || typeof body !== 'object') {
    throw new ApiError(200, body, 'Não foi possível concluir a entrada.');
  }
  const record = body as Record<string, unknown>;
  const expiresIn = record.expires_in;
  return {
    access_token: token,
    token_type:
      typeof record.token_type === 'string' ? record.token_type : 'bearer',
    expires_in:
      typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn >= 0
        ? expiresIn
        : undefined,
    user:
      record.user && typeof record.user === 'object'
        ? (record.user as User)
        : undefined,
  };
}
