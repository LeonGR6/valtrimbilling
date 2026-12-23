import assert from 'node:assert/strict'
import test from 'node:test'
import { decomposeColor, getContrastRatio } from '@mui/material/styles'
import theme from '../src/styles/theme.js'
import { customerServiceTheme } from '../src/styles/customerServiceTheme.js'
import { labelColor } from '../src/features/customer-service/utils/labelColor.js'

const appTheme = (mode) => ({ ...theme, ...theme.colorSchemes[mode] })

// A label's background: its color at 16% over a card, as Pill paints it.
function tint(color, card) {
  const [front, back] = [color, card].map((value) => decomposeColor(value).values)
  return `rgb(${front.slice(0, 3).map((value, index) => Math.round(value * 0.16 + back[index] * 0.84)).join(', ')})`
}

for (const mode of ['light', 'dark']) {
  test(`Customer Service labels, text and buttons can be read in ${mode} mode`, () => {
    const own = customerServiceTheme(appTheme(mode))
    const { palette } = own
    const card = palette.background.paper

    for (const color of ['secondary', 'success', 'info', 'warning', 'error', 'answered', 'atRisk', 'neutral']) {
      const main = color === 'neutral' ? palette.text.secondary : palette[color].main
      assert.ok(getContrastRatio(labelColor(own, color), tint(main, card)) >= 4.5, `${color} label`)
    }
    for (const color of ['primary', 'error']) {
      assert.ok(getContrastRatio(palette[color].main, card) >= 4.5, `${color} text`)
      assert.ok(getContrastRatio(palette[color].contrastText, palette[color].main) >= 4.5, `${color} button`)
    }
    assert.ok(getContrastRatio(palette.text.secondary, card) >= 4.5, 'muted text')
  })
}

test('the menu and the other pages keep the colors of the app', () => {
  const app = appTheme('dark')
  customerServiceTheme(app)
  assert.equal(app.palette.primary.main, '#3B82F6')
  assert.equal(app.palette.error.main, '#EF4444')
  assert.equal(app.palette.text.secondary, '#94A3B8')
  assert.equal(app.components.MuiDialog, undefined)
})
