import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

// MUI 9 no longer reads system props on Typography: `color` takes only the names below, and `fontWeight` or
// `letterSpacing` reach the DOM as attributes with no effect. DialogContentText and Link render a Typography; the
// `color` of a Link does accept palette paths.
const TYPOGRAPHY_COLOR_MESSAGE =
  "Typography ignores this color. Use textPrimary, textSecondary, textDisabled, primary, secondary, error, warning, info or success; any other palette path goes in sx, e.g. sx={{ color: 'warning.dark' }}."
const TYPOGRAPHY_COLOR = "JSXOpeningElement[name.name=/^(Typography|DialogContentText)$/] > JSXAttribute[name.name='color']"

const ignoredTypographyProps = [
  {
    selector:
      'JSXOpeningElement[name.name=/^(Typography|DialogContentText|Link)$/] > JSXAttribute[name.name=/^(fontWeight|letterSpacing)$/]',
    message: 'Typography ignores fontWeight and letterSpacing as props. Put them in sx, e.g. sx={{ fontWeight: 700 }}.',
  },
  {
    selector: `${TYPOGRAPHY_COLOR} > Literal:not([value=/^(text(Primary|Secondary|Disabled)|primary|secondary|error|warning|info|success|inherit)$/])`,
    message: TYPOGRAPHY_COLOR_MESSAGE,
  },
  {
    // Palette paths inside an expression: color={late ? 'error.main' : 'text.secondary'}, color={`${tone}.main`}
    selector: `${TYPOGRAPHY_COLOR} > JSXExpressionContainer :matches(Literal[value=/^\\w+\\.\\w+$/], TemplateElement[value.raw=/\\.\\w+$/])`,
    message: TYPOGRAPHY_COLOR_MESSAGE,
  },
]

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      'no-restricted-syntax': ['error', ...ignoredTypographyProps],
    },
  },
  {
    files: ['*.config.js'],
    languageOptions: { globals: globals.node },
  },
])
