import { fileNameFromPdfUrl } from './processar';
import type { CoverLetterResponse } from './types';

type CoverLetterErrorLike = {
  status?: number;
  message?: string;
  outdated?: { message?: string } | null;
};

export const COVER_LETTER_PATH = '/users/me/cover-letter';

export const COVER_LETTER_LOGIN_REQUIRED =
  'Entre na sua conta para gerar a carta.';
export const COVER_LETTER_SESSION_EXPIRED =
  'Sessão expirada. Entre novamente para gerar a carta.';
export const COVER_LETTER_FAILED =
  'Não foi possível gerar a carta.';
export const COVER_LETTER_BAD_REQUEST =
  'Não foi possível gerar a carta para esta empresa.';
export const COVER_LETTER_COMPANY_REQUIRED =
  'Informe a empresa para gerar a carta.';
/** Limite que a API aplica em `empresa`. O campo e o POST param aqui. */
export const COVER_LETTER_COMPANY_MAX = 100;
export const COVER_LETTER_COMPANY_TOO_LONG =
  'A empresa pode ter no máximo 100 caracteres.';
/**
 * O Safari cancela o download do blob se a object URL for revogada
 * no mesmo turno do clique. O revoke fica para o turno seguinte.
 */
export const COVER_LETTER_OBJECT_URL_REVOKE_DELAY_MS = 250;
export const COVER_LETTER_QUOTA =
  'Limite de uso atingido. Não é possível gerar a carta agora.';
export const COVER_LETTER_DOWNLOAD_FAILED =
  'Não foi possível baixar o PDF da carta.';
export const COVER_LETTER_RATE_LIMIT = 'Muitas tentativas, tente mais tarde.';
export const COVER_LETTER_CV_GUIDANCE =
  'Envie ou complete o currículo para gerar a carta.';
export const COVER_LETTER_STATUS_CHECK_FAILED =
  'Não foi possível verificar o currículo. Tente de novo.';
export const COVER_LETTER_PDF_INVALID =
  'O arquivo recebido não é um PDF válido.';
export const COVER_LETTER_COPY_SUCCESS = 'Carta copiada.';
export const COVER_LETTER_COPY_FAILED = 'Não foi possível copiar a carta.';
export const COVER_LETTER_MISSING_COMPANY =
  'Esta análise não tem empresa. A carta só pode ser gerada quando a vaga informa o nome da empresa.';

/**
 * POST /users/me/cover-letter — 200 { texto_resposta, pdf_url, user_id }.
 * Quebras de linha de `texto_resposta` sao preservadas.
 */
export function parseCoverLetterResponse(payload: unknown): CoverLetterResponse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Resposta de carta em formato invalido');
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.texto_resposta !== 'string') {
    throw new Error('Resposta de carta em formato invalido');
  }
  const pdfUrl =
    typeof record.pdf_url === 'string' ? record.pdf_url.trim() : '';
  return {
    texto_resposta: record.texto_resposta,
    pdf_url: pdfUrl,
    user_id:
      typeof record.user_id === 'string' && record.user_id.trim()
        ? record.user_id.trim()
        : undefined,
  };
}

/** Extrai o nome do arquivo. Absoluto ou relativo: o GET sai pela base da API. */
export function coverLetterFileName(
  pdfUrl: string | null | undefined,
): string | null {
  return fileNameFromPdfUrl(pdfUrl);
}

/** O que cabe no campo, sem aparar espaços. O navegador conta o mesmo que `slice`. */
export function limitCoverLetterCompanyInput(value: string): string {
  return value.slice(0, COVER_LETTER_COMPANY_MAX);
}

/** Valor exato de `{ empresa }`. Nunca passa de 100 caracteres. */
export function coverLetterCompanyToSend(value: string): string {
  return limitCoverLetterCompanyInput(value).trim();
}

const INVALID_DOWNLOAD_CHARS = /[<>:"/\\|?*\u0000-\u001F\u007F]/g;

/** Nome do arquivo a partir da empresa enviada, sem caractere inválido. */
export function coverLetterDownloadFileName(company: string): string {
  const cleaned = company
    .replace(INVALID_DOWNLOAD_CHARS, '')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '');
  if (!cleaned) {
    return 'carta.pdf';
  }
  return `Carta de apresentação para ${cleaned}.pdf`;
}

type CoverLetterDownloadHooks = {
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  clickAnchor?: (anchor: HTMLAnchorElement) => void;
  scheduleRevoke?: (run: () => void) => void;
};

/**
 * Baixa o PDF da carta. A âncora entra no documento antes do clique
 * (o Safari ignora `download` fora do DOM) e a object URL só é revogada
 * depois, num turno adiado.
 */
export function triggerCoverLetterDownload(
  bytes: ArrayBuffer,
  fileName: string,
  hooks: CoverLetterDownloadHooks = {},
): void {
  const createObjectUrl =
    hooks.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectUrl =
    hooks.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const clickAnchor =
    hooks.clickAnchor ?? ((anchor: HTMLAnchorElement) => anchor.click());
  const scheduleRevoke =
    hooks.scheduleRevoke ??
    ((run: () => void) => {
      window.setTimeout(run, COVER_LETTER_OBJECT_URL_REVOKE_DELAY_MS);
    });

  const blob = new Blob([bytes], { type: 'application/pdf' });
  const href = createObjectUrl(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.tabIndex = -1;
  anchor.setAttribute('aria-hidden', 'true');
  document.body.appendChild(anchor);
  try {
    clickAnchor(anchor);
  } finally {
    scheduleRevoke(() => {
      revokeObjectUrl(href);
      anchor.remove();
    });
  }
}

export function coverLetterErrorLeaksInternals(message: string): boolean {
  const lower = message.toLowerCase();
  if (lower.includes('http://') || lower.includes('https://')) {
    return true;
  }
  if (
    lower.includes('/users/me') ||
    lower.includes('cover-letter') ||
    lower.includes('/files/')
  ) {
    return true;
  }
  if (lower.includes('authorization') || lower.includes('bearer ')) {
    return true;
  }
  if (/\.py\b/.test(lower) || lower.includes('traceback')) {
    return true;
  }
  if (
    lower.includes('jwt-') ||
    lower.includes('access_token') ||
    lower.includes('x-user-id')
  ) {
    return true;
  }
  return false;
}

export function safeCoverLetterErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as CoverLetterErrorLike;
    if (record.message === COVER_LETTER_LOGIN_REQUIRED) {
      return COVER_LETTER_LOGIN_REQUIRED;
    }
    if (record.message === COVER_LETTER_COMPANY_REQUIRED) {
      return COVER_LETTER_COMPANY_REQUIRED;
    }
    if (record.status === 401) {
      return COVER_LETTER_SESSION_EXPIRED;
    }
    if (record.status === 400) {
      return COVER_LETTER_BAD_REQUEST;
    }
    if (record.status === 402 || record.status === 429) {
      return COVER_LETTER_QUOTA;
    }
    if (
      record.outdated?.message?.trim() &&
      !coverLetterErrorLeaksInternals(record.outdated.message)
    ) {
      return record.outdated.message;
    }
  }
  return COVER_LETTER_FAILED;
}

function detailFromBody(body: unknown): string {
  if (typeof body === 'string') {
    return body;
  }
  if (!body || typeof body !== 'object') {
    return '';
  }
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === 'string') {
    return detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => validationItemText(item))
      .filter(Boolean)
      .join(' ');
  }
  if (detail && typeof detail === 'object') {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === 'string') {
      return message;
    }
  }
  return '';
}

function validationItemText(item: unknown): string {
  if (typeof item === 'string') {
    return item;
  }
  if (!item || typeof item !== 'object') {
    return '';
  }
  const record = item as { msg?: unknown; type?: unknown; ctx?: unknown };
  const parts: string[] = [];
  if (typeof record.msg === 'string') {
    parts.push(record.msg);
  }
  if (typeof record.type === 'string') {
    parts.push(record.type);
  }
  if (record.ctx && typeof record.ctx === 'object' && 'max_length' in record.ctx) {
    const maxLength = (record.ctx as { max_length?: unknown }).max_length;
    if (typeof maxLength === 'number') {
      parts.push(String(maxLength));
    }
  }
  return parts.join(' ');
}

function statusOf(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('status' in error)) {
    return null;
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

/** Texto cru do corpo, só para classificar. A tela não exibe este retorno. */
export function coverLetterErrorDetail(error: unknown): string {
  if (!error || typeof error !== 'object' || !('body' in error)) {
    return '';
  }
  return detailFromBody((error as { body?: unknown }).body);
}

export function isCoverLetterEmptyCompanyError(error: unknown): boolean {
  if (statusOf(error) !== 400) {
    return false;
  }
  const detail = coverLetterErrorDetail(error).toLowerCase();
  return detail.includes('nome da empresa') && detail.includes('vazio');
}

function isCompanyLengthDetail(detail: string): boolean {
  const text = detail.toLowerCase();
  if (
    text.includes('string_too_long') ||
    text.includes('string should have at most') ||
    text.includes('too long')
  ) {
    return true;
  }
  if (text.includes('longa') || text.includes('longo')) {
    return text.includes('empresa') || text.includes('caracter');
  }
  const mentionsSize =
    text.includes('100') ||
    text.includes('maximo') ||
    text.includes('máximo') ||
    text.includes('max_length') ||
    text.includes('limite');
  const mentionsField = text.includes('empresa') || text.includes('caracter');
  return mentionsSize && mentionsField;
}

/** 400 de empresa acima do limite. Não usa o `detail` cru na tela. */
export function isCoverLetterCompanyTooLongError(error: unknown): boolean {
  if (statusOf(error) !== 400 || isCoverLetterEmptyCompanyError(error)) {
    return false;
  }
  return isCompanyLengthDetail(coverLetterErrorDetail(error));
}

/**
 * 400 de currículo/embeddings/contexto. 5xx, rede e validação de empresa
 * não entram aqui. Não usa a mensagem já sanitizada, porque o cliente
 * troca todo 400 por um texto genérico.
 */
export function isCoverLetterCvContextError(error: unknown): boolean {
  if (statusOf(error) !== 400) {
    return false;
  }
  if (isCoverLetterEmptyCompanyError(error) || isCoverLetterCompanyTooLongError(error)) {
    return false;
  }
  const detail = coverLetterErrorDetail(error).toLowerCase();
  if (!detail) {
    return false;
  }
  return (
    detail.includes('embedding') ||
    detail.includes('curriculo') ||
    detail.includes('currículo') ||
    detail.includes('contexto do candidato') ||
    detail.includes('contexto do cv') ||
    detail.includes('contexto do currículo')
  );
}

export function safeCoverLetterDownloadMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as CoverLetterErrorLike;
    if (record.status === 401) {
      return COVER_LETTER_SESSION_EXPIRED;
    }
    if (record.status === 402 || record.status === 429) {
      return COVER_LETTER_QUOTA;
    }
  }
  return COVER_LETTER_DOWNLOAD_FAILED;
}
