/**
 * EMI in demo mode: add one from the expense form (the EMI choice at the top, Total and the Months chips), see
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

  await page.getByTestId('emi-mode').click()
  await expect(page.getByTestId('emi-mode')).toHaveAttribute('aria-checked', 'true')
  // The amount is now the plan's total, and 12 months is picked to start with.
  await expect(page.getByLabel(/^Total in /)).toHaveValue(/12,?000/)
  await expect(page.getByTestId('emi-months-12')).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('emi-months-6').click()
  await expect(page.getByTestId('emi-plan')).toContainText('₹2,000 a month · 6 instalments')
  await page.getByTestId('emi-months-12').click()
  await expect(page.getByTestId('emi-plan')).toContainText('₹1,000 a month · 12 instalments')
  await expect(page.getByTestId('emi-bar')).toBeVisible()
  // Repeat isn't offered in the More card for an EMI.
  await page.getByTestId('more-card').locator('button[aria-expanded]').first().click()
  await expect(page.locator('#expense-repeat')).toHaveCount(0)
  await page.getByTestId('expense-save').click()

  await expect(page).toHaveURL(/\/groups\/g_goa$/)
  // The new expense's own row, found by its description and waited for as one locator (the list
  // may still be settling): exactly one Laptop row, and it carries the chip.
  const row = page.getByTestId('expense-row').filter({ hasText: 'Laptop' })
  await expect(row.filter({ hasText: 'EMI 1/12' })).toBeVisible({ timeout: 15_000 })
  await expect(row).toHaveCount(1)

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
