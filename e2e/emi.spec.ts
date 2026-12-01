/**
 * EMI in demo mode: add one from the expense form (More → Repeat → EMI, Total and Months), see
 * instalment 1 in the group, then pay off the rest and see the plan end. The seeded phone EMI in
 * the flat shows catch-up adding the months already due. Selectors prefer testids and roles.
 */
import { expect, test as base, type Page } from '@playwright/test'

/** Signed in to demo mode in Advanced, as smoke.spec.ts does, failing on any uncaught page error. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      if (localStorage.getItem('splitnow-mode') === null) localStorage.setItem('splitnow-mode', 'advanced')
      if (localStorage.getItem('splitnow-voice-teach') === null) localStorage.setItem('splitnow-voice-teach', '{"intro":true,"visits":0,"nextAt":9999,"tip":0}')
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('/')
    await page.getByTestId('demo-name').or(page.getByPlaceholder('Your name')).first().fill('Asha')
    await page
      .getByTestId('demo-start')
      .or(page.getByRole('button', { name: /start exploring|continue/i }))
      .first()
      .click()
    await expect(page.getByTestId('home-greeting')).toBeVisible()
    await use(page)
    expect(errors, 'no uncaught page errors').toEqual([])
  },
})

test('add an EMI, see instalment 1 in the group, pay off the rest and see it end', async ({ page }) => {
  await page.goto('/groups/g_goa')
  await page.getByTestId('nav-create').click()
  await expect(page).toHaveURL(/\/add\?group=g_goa/)
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Laptop')
  await page.getByLabel('Amount', { exact: true }).or(page.getByPlaceholder('0.00')).first().fill('12000')

  await page.getByTestId('more-card').locator('button[aria-expanded]').first().click()
  await page.locator('#expense-repeat').click()
  await page.getByRole('option', { name: 'EMI' }).click()
  // The amount is now the plan's total.
  await expect(page.getByLabel(/^Total in /)).toHaveValue(/12,?000/)
  await page.locator('#emi-months').fill('12')
  await expect(page.getByTestId('emi-plan')).toBeVisible()
  await page.getByTestId('expense-save').click()

  await expect(page).toHaveURL(/\/groups\/g_goa$/)
  const row = page.getByTestId('expense-row').filter({ hasText: 'Laptop' })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row).toContainText('EMI 1/12')

  await row.click()
  const card = page.getByTestId('emi-card')
  await expect(card).toBeVisible()
  await card.getByTestId('emi-payoff').click()
  await page.getByTestId('confirm-ok').click()
  await expect(card).toContainText(/Paid off/)
  await expect(card.getByTestId('emi-payoff')).toHaveCount(0)

  await page.goto('/groups/g_goa')
  await expect(page.getByTestId('expense-row').filter({ hasText: 'Laptop' }).filter({ hasText: 'EMI paid off' })).toBeVisible()
})

test('the seeded phone EMI catches up to the months already due when the flat opens', async ({ page }) => {
  await page.goto('/groups/g_flat')
  const phones = page.getByTestId('expense-row').filter({ hasText: 'Phone' })
  // Instalment 1 plus 2 to 4, added on opening (three months started).
  await expect(phones).toHaveCount(4, { timeout: 15_000 })
  await expect(phones.filter({ hasText: 'EMI 4/12' })).toHaveCount(1)
})
