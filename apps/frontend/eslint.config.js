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

// Stack, Box and Typography read no layout system props either: they reach the DOM as attributes with no effect.
// `direction`, `spacing`, `divider` and `useFlexGap` are real props of Stack. `noWrap`, `align` and `gutterBottom`
// are real props of Typography.
const LAYOUT_PROPS = [
  'display|position|top|right|bottom|left|zIndex|overflow|overflow[XY]|visibility|whiteSpace|textOverflow|boxSizing',
  'flex|flex(Direction|Wrap|Grow|Shrink|Basis)|order|alignItems|alignContent|alignSelf|justify(Content|Items|Self)',
  'gap|rowGap|columnGap|grid(Area|Row|Column|Gap|RowGap|ColumnGap|Auto(Flow|Columns|Rows)|Template(Columns|Rows|Areas))',
  'width|height|(min|max)(Width|Height)|textAlign|textTransform|lineHeight|font(Family|Size|Style)|typography',
  '[mp][trblxy]?|(margin|padding)(Top|Right|Bottom|Left|X|Y|Inline|InlineStart|InlineEnd|Block|BlockStart|BlockEnd)?',
  'border|border(Top|Right|Bottom|Left|Color|Radius)|outline|bgcolor|backgroundColor|boxShadow',
].join('|')

const ignoredLayoutProps = [
  {
    selector: `JSXOpeningElement[name.name=/^(Stack|Box|Typography|DialogContentText)$/] > JSXAttribute[name.name=/^(${LAYOUT_PROPS})$/]`,
    message: "MUI ignores this layout prop. Put it in sx, e.g. sx={{ alignItems: 'center' }}.",
  },
  {
    // `color` is a real prop of Typography only; weight and spacing are covered for it above.
    selector:
      'JSXOpeningElement[name.name=/^(Stack|Box)$/] > JSXAttribute[name.name=/^(color|fontWeight|letterSpacing)$/]',
    message: 'Stack and Box ignore text style props. Put them in sx.',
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
      'no-restricted-syntax': ['error', ...ignoredTypographyProps, ...ignoredLayoutProps],
    },
  },
  {
    files: ['*.config.js'],
    languageOptions: { globals: globals.node },
  },
])
