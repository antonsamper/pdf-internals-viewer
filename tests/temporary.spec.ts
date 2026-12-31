import { expect, test } from '@playwright/test';

for (const name of ['first', 'second']) {
  test(`temporary failure, ${name}`, async ({ page }) => {
    await page.goto('/');
    expect(await page.title()).toBe('temporary failure');
  });
}
