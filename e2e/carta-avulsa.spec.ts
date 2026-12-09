import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from './fixtures';

import {
  mockAuthSuccess,
  mockCoverLetter,
  mockLegalRoutes,
  mockedPdfBytes,
  mockedStatus,
  mockUserFile,
  mockUserStatus,
} from './helpers';

const letterText = 'Ola, equipe da Acme.\nTenho interesse na vaga.\n\nAtenciosamente.';

async function login(page: Page) {
  await page.goto('/entrar');
  await page.getByTestId('login-email').fill('ada@example.com');
  await page.getByTestId('login-password').fill('senha-segura');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('home-shell')).toBeVisible();
}

async function expectNoHorizontalScroll(page: Page) {
  const fits = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth <= root.clientWidth;
  });
  expect(fits).toBe(true);
}

test('gera a carta só com a empresa e baixa o PDF', async ({ page }, testInfo) => {
  const coverPosts: Array<{ empresa: unknown; keys: string[]; authorization?: string }> = [];
  const fileGets: string[] = [];

  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/users/me/cover-letter')) {
      const body = request.postDataJSON() as Record<string, unknown>;
      coverPosts.push({
        empresa: body.empresa,
        keys: Object.keys(body),
        authorization: request.headers().authorization,
      });
      expect(request.url()).not.toContain('jwt-login');
      expect(request.url()).not.toContain('token=');
    }
    if (request.url().includes('/users/me/files/')) {
      fileGets.push(request.url());
      expect(request.headers().authorization).toBe('Bearer jwt-login');
      expect(request.url()).not.toContain('jwt-login');
      expect(request.url()).not.toContain('token=');
    }
  });

  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockCoverLetter(page, (empresa) => ({
    body: {
      texto_resposta: letterText,
      pdf_url: '/users/me/files/carta-acme.pdf',
      user_id: 'user-1',
      empresa,
    },
  }));
  await mockUserFile(page, { body: mockedPdfBytes });

  await page.setViewportSize({ width: 360, height: 800 });
  await login(page);
  await page.getByTestId('shortcut-carta').click();
  await expect(page).toHaveURL(/\/app\/carta$/);
  await expect(page.getByTestId('carta-page')).toBeVisible();
  await expect(page.getByLabel('Empresa')).toBeVisible();
  await expect(page.getByLabel(/cargo/i)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.screenshot({
    path: testInfo.outputPath('carta-avulsa-vazia-360.png'),
    fullPage: true,
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('cover-letter-company').fill('  Acme  ');
  await page.getByTestId('cover-letter-generate').click();
  await expect(page.getByTestId('cover-letter-text')).toHaveText(letterText);
  await expect(page.getByTestId('cover-letter-title')).toHaveText(
    'Carta de apresentação para Acme',
  );
  expect(coverPosts).toEqual([
    { empresa: 'Acme', keys: ['empresa'], authorization: 'Bearer jwt-login' },
  ]);
  await expect(page.getByTestId('cover-letter-quota')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.screenshot({
    path: testInfo.outputPath('carta-avulsa-sucesso-1280.png'),
    fullPage: true,
  });

  await page.getByTestId('cover-letter-download').click();
  await expect(page.getByTestId('cover-letter-download-success')).toBeVisible();
  expect(fileGets.some((url) => url.includes('/users/me/files/carta-acme.pdf'))).toBe(true);

  const stored = await page.evaluate(() => ({
    local: JSON.stringify(window.localStorage),
    session: JSON.stringify(window.sessionStorage),
  }));
  expect(stored.session).toBe('{}');
  expect(stored.local).not.toContain('Acme');
  expect(stored.local).not.toContain('Tenho interesse');
  expect(stored.local).not.toMatch(
    /cv_file|original_file|object_key|chroma_dir|vector_store|extracted_text_object_key|jwt-login/i,
  );
});

test('sem embeddings orienta o currículo e não chama a carta', async ({ page }, testInfo) => {
  let coverPosts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/users/me/cover-letter')) {
      coverPosts += 1;
    }
  });

  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockUserStatus(page, {
    ...mockedStatus,
    has_cv: true,
    has_embeddings: false,
  });
  await mockCoverLetter(page, () => ({
    body: {
      texto_resposta: letterText,
      pdf_url: '/users/me/files/carta-acme.pdf',
      user_id: 'user-1',
    },
  }));

  await page.setViewportSize({ width: 360, height: 800 });
  await login(page);
  await page.getByTestId('shortcut-carta').click();
  await expect(page.getByTestId('cover-letter-cv-gate')).toBeVisible();
  await expect(page.getByTestId('cover-letter-cv-gate')).toContainText(
    'Envie ou complete o currículo para gerar a carta.',
  );
  await page.getByTestId('cover-letter-company').fill('Acme');
  await expect(page.getByTestId('cover-letter-generate')).toBeDisabled();
  await page.getByTestId('cover-letter-generate').click({ force: true });
  expect(coverPosts).toBe(0);
  await expect(page.getByTestId('cover-letter-company')).toHaveValue('Acme');
  await expectNoHorizontalScroll(page);
  await page.screenshot({
    path: testInfo.outputPath('carta-avulsa-sem-embeddings-360.png'),
    fullPage: true,
  });

  await page.getByTestId('cover-letter-cv-link').click();
  await expect(page).toHaveURL(/\/app\/curriculo$/);
  await expect(page.getByTestId('curriculo-page')).toBeVisible();
  expect(coverPosts).toBe(0);
});

const letterPdf = {
  texto_resposta: letterText,
  pdf_url: '/users/me/files/carta-acme.pdf',
  user_id: 'user-1',
};

async function openCarta(page: Page) {
  await page.goto('/entrar');
  await login(page);
  await page.getByTestId('shortcut-carta').click();
  await expect(page).toHaveURL(/\/app\/carta$/);
  await expect(page.getByTestId('cover-letter-company')).toBeVisible();
  await expect(page.getByTestId('carta-loading')).toHaveCount(0);
}

test('colar 150 caracteres trava em 100 e o POST não passa disso', async ({ page }) => {
  const empresas: string[] = [];
  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockCoverLetter(page, (empresa) => {
    empresas.push(empresa);
    return { body: letterPdf };
  });

  await openCarta(page);
  const company = page.getByTestId('cover-letter-company');
  await expect(company).toHaveAttribute('maxlength', '100');
  await company.fill('A'.repeat(150));
  await expect(company).toHaveValue('A'.repeat(100));
  await company.press('B');
  await expect(company).toHaveValue('A'.repeat(100));

  await company.evaluate((element, text) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'C'.repeat(150));
  await expect(company).toHaveValue('C'.repeat(100));

  await page.getByTestId('cover-letter-generate').click();
  await expect(page.getByTestId('cover-letter-text')).toBeVisible();
  expect(empresas).toEqual(['C'.repeat(100)]);
  expect(empresas[0]?.length).toBe(100);
});

test('400 de currículo ausente pede para enviar o CV', async ({ page }) => {
  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockCoverLetter(page, () => ({
    status: 400,
    body: {
      detail:
        'Curriculo nao esta pronto para analise. Embeddings do usuario nao encontrados. POST /users/me/rebuild-embeddings cv_file object_key chroma_dir',
    },
  }));

  await openCarta(page);
  await page.getByTestId('cover-letter-company').fill('Acme');
  await page.getByTestId('cover-letter-generate').click();

  const gate = page.getByTestId('cover-letter-cv-gate');
  await expect(gate).toBeVisible();
  await expect(gate).toContainText('Envie ou complete o currículo para gerar a carta.');
  await expect(page.getByTestId('cover-letter-error')).toHaveCount(0);
  await expect(page.getByTestId('cover-letter-generate')).toBeDisabled();
  await expect(page.locator('body')).not.toContainText(
    /embedding|rebuild|\/users\/me|cv_file|object_key|chroma_dir/i,
  );
});

test('400 de empresa vazia ou longa mostra validação e não o aviso de CV', async ({
  page,
}) => {
  let step = 0;
  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockCoverLetter(page, () => {
    step += 1;
    if (step === 1) {
      return {
        status: 400,
        body: {
          detail:
            'Nome da empresa nao pode ser vazio. POST /users/me/cover-letter cv_file',
        },
      };
    }
    return {
      status: 400,
      body: {
        detail: [
          {
            type: 'string_too_long',
            loc: ['body', 'empresa'],
            msg: 'String should have at most 100 characters',
            input: `NAO-EXIBIR-${'x'.repeat(150)}`,
            ctx: { max_length: 100 },
          },
        ],
      },
    };
  });

  await openCarta(page);
  const company = page.getByTestId('cover-letter-company');
  await company.fill('Acme');
  await page.getByTestId('cover-letter-generate').click();
  await expect(page.getByTestId('cover-letter-company-error')).toHaveText(
    'Informe a empresa para gerar a carta.',
  );
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);
  await expect(page.getByTestId('cover-letter-error')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\/users\/me|cv_file/i);

  await company.fill('Acme Ltda');
  await page.getByTestId('cover-letter-generate').click();
  await expect(page.getByTestId('cover-letter-company-error')).toHaveText(
    'A empresa pode ter no máximo 100 caracteres.',
  );
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(
    /String should have|string_too_long|NAO-EXIBIR/i,
  );
  await expect(company).toHaveValue('Acme Ltda');
});

test('5xx e erro de rede oferecem retry e nunca pedem o CV', async ({ page }) => {
  let mode: 'server' | 'network' | 'ok' = 'server';
  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await page.route('**/users/me/cover-letter', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    if (mode === 'network') {
      await route.abort('failed');
      return;
    }
    if (mode === 'server') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          detail:
            'Curriculo nao esta pronto. Embeddings do usuario nao encontrados. File "/app/main.py" traceback cv_file object_key chroma_dir vector_store extracted_text_object_key',
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(letterPdf),
    });
  });

  await openCarta(page);
  const company = page.getByTestId('cover-letter-company');
  await company.fill('Empresa Alfa');
  await page.getByTestId('cover-letter-generate').click();

  const serverError = page.getByTestId('cover-letter-error');
  await expect(serverError).toBeVisible();
  await expect(serverError).toContainText('Não foi possível gerar a carta.');
  await expect(page.getByTestId('cover-letter-retry')).toBeVisible();
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);
  await expect(serverError).not.toContainText(
    /main\.py|traceback|embedding|curriculo|cv_file|object_key|chroma_dir|vector_store|extracted_text/i,
  );
  await expect(company).toHaveValue('Empresa Alfa');

  mode = 'ok';
  await page.getByTestId('cover-letter-retry').click();
  await expect(page.getByTestId('cover-letter-text')).toHaveText(letterText);
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);

  mode = 'network';
  await company.fill('Empresa Beta');
  await page.getByTestId('cover-letter-generate').click();
  const networkError = page.getByTestId('cover-letter-error');
  await expect(networkError).toBeVisible();
  await expect(networkError).toContainText('Não foi possível gerar a carta.');
  await expect(page.getByTestId('cover-letter-retry')).toBeVisible();
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);
  await expect(networkError).not.toContainText(/failed to fetch|https:|cover-letter/i);
  await expect(company).toHaveValue('Empresa Beta');

  mode = 'ok';
  await page.getByTestId('cover-letter-retry').click();
  await expect(page.getByTestId('cover-letter-text')).toHaveText(letterText);
  await expect(page.getByTestId('cover-letter-cv-gate')).toHaveCount(0);
});

test('título e download usam a empresa enviada e revogam a URL depois do clique', async ({
  page,
}) => {
  const hostile = 'Acme/Beta: <b>x</b>';
  const expectedName = 'Carta de apresentação para AcmeBeta bxb.pdf';

  await page.addInitScript(() => {
    const order: string[] = [];
    Object.assign(window, { __maeDownloadOrder: order });
    const originalCreate = URL.createObjectURL.bind(URL);
    const originalRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = ((blob: Blob) => {
      const url = originalCreate(blob);
      order.push('create');
      return url;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = ((url: string) => {
      order.push('revoke');
      return originalRevoke(url);
    }) as typeof URL.revokeObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      const name = this.download;
      const href = this.getAttribute('href') ?? '';
      if (name || href.startsWith('blob:')) {
        if (order.includes('revoke')) {
          order.push('revoke-before-click');
        }
        order.push(`click:${name}`);
      }
      return originalClick.call(this);
    };
  });

  await mockLegalRoutes(page);
  await mockAuthSuccess(page);
  await mockCoverLetter(page, () => ({ body: letterPdf }));
  await mockUserFile(page, { body: mockedPdfBytes });

  await openCarta(page);
  const company = page.getByTestId('cover-letter-company');
  await company.fill(hostile);
  await page.getByTestId('cover-letter-generate').click();

  const title = page.getByTestId('cover-letter-title');
  await expect(title).toHaveText(`Carta de apresentação para ${hostile}`);
  await expect(title.locator('*')).toHaveCount(0);
  expect(await title.innerHTML()).not.toMatch(/<b|<script|<img/i);

  await company.fill('Outra Empresa');
  await expect(title).toHaveText(`Carta de apresentação para ${hostile}`);

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('cover-letter-download').click();
  const download = await downloadPromise;
  await expect(page.getByTestId('cover-letter-download-success')).toBeVisible();

  expect(download.suggestedFilename()).toBe(expectedName);
  expect(download.suggestedFilename()).not.toMatch(/[<>:"/\\|?*]/);
  expect(download.suggestedFilename()).not.toContain('Outra');
  const saved = await download.path();
  expect(saved).toBeTruthy();
  const bytes = await readFile(saved!);
  expect(bytes.subarray(0, 4).toString('utf8')).toBe('%PDF');

  await expect.poll(async () => {
    return page.evaluate(() => {
      const order =
        (window as unknown as { __maeDownloadOrder?: string[] }).__maeDownloadOrder ??
        [];
      const clickAt = order.findIndex((entry) => entry.startsWith('click:'));
      const revokeAt = order.indexOf('revoke');
      if (order.includes('revoke-before-click')) {
        return 'early';
      }
      if (clickAt < 0 || revokeAt < 0) {
        return 'pending';
      }
      if (revokeAt < clickAt) {
        return 'early';
      }
      return order[clickAt] ?? '';
    });
  }).toBe(`click:${expectedName}`);

  const stored = await page.evaluate(() => ({
    local: JSON.stringify(window.localStorage),
    session: JSON.stringify(window.sessionStorage),
  }));
  expect(stored.session).toBe('{}');
  expect(stored.local).not.toContain('Acme');
  expect(stored.local).not.toContain('Outra Empresa');
  expect(stored.local).not.toMatch(
    /cv_file|original_file|object_key|chroma_dir|vector_store|extracted_text_object_key|jwt-login/i,
  );
});
