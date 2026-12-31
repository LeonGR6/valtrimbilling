import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Box,
  Link,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material'
import { catalogTableSx } from '../../../components/common/CatalogPage'
import { assistantLinkHref } from '../services/assistantLinks.js'

const ALIGNMENTS = new Set(['left', 'right', 'center'])
const CELL_MAX_WIDTH = 360
const alignOf = (align) => (ALIGNMENTS.has(align) ? align : undefined)

const appOrigin = typeof window === 'undefined' ? null : window.location.origin

// The answer of the assistant is Markdown written by the model: rendered with the app's own components, never as
// HTML (raw HTML in it is dropped). Images are never loaded (only their text is shown) and only links inside the app
// are kept, in a new tab; a link to anywhere else shows as plain text. See assistantLinks.js for why.
const components = {
  p: ({ children }) => (
    <Typography variant="body2" component="p" sx={{ my: 1, lineHeight: 1.65, '&:first-of-type': { mt: 0 } }}>
      {children}
    </Typography>
  ),
  h1: ({ children }) => <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, mt: 2, mb: 1 }}>{children}</Typography>,
  h2: ({ children }) => <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, mt: 2, mb: 1 }}>{children}</Typography>,
  h3: ({ children }) => <Typography variant="subtitle2" component="h4" sx={{ fontWeight: 700, mt: 1.5, mb: 0.75 }}>{children}</Typography>,
  h4: ({ children }) => <Typography variant="subtitle2" component="h4" sx={{ fontWeight: 700, mt: 1.5, mb: 0.75 }}>{children}</Typography>,
  ul: ({ children }) => <Box component="ul" sx={{ my: 1, pl: 3, '& li': { mb: 0.5 } }}>{children}</Box>,
  ol: ({ children }) => <Box component="ol" sx={{ my: 1, pl: 3, '& li': { mb: 0.5 } }}>{children}</Box>,
  li: ({ children }) => <Typography variant="body2" component="li" sx={{ lineHeight: 1.6 }}>{children}</Typography>,
  strong: ({ children }) => <Box component="strong" sx={{ fontWeight: 700 }}>{children}</Box>,
  a: ({ href, children }) => {
    const safeHref = assistantLinkHref(href, appOrigin)
    if (!safeHref) return <Box component="span">{children}</Box>
    return <Link href={safeHref} target="_blank" rel="noopener noreferrer">{children}</Link>
  },
  img: ({ alt }) => (alt ? <Box component="span" sx={{ color: 'text.secondary' }}>{`[${alt}]`}</Box> : null),
  code: ({ children }) => (
    <Box
      component="code"
      sx={{ fontFamily: 'monospace', fontSize: '0.85em', px: 0.5, py: 0.125, borderRadius: 0.5, bgcolor: 'action.hover' }}
    >
      {children}
    </Box>
  ),
  pre: ({ children }) => (
    <Box component="pre" sx={{ my: 1, p: 1.5, borderRadius: 1, bgcolor: 'action.hover', overflowX: 'auto', fontSize: 13 }}>
      {children}
    </Box>
  ),
  blockquote: ({ children }) => (
    <Box component="blockquote" sx={{ my: 1, mx: 0, pl: 1.5, borderLeft: 3, borderColor: 'divider', color: 'text.secondary' }}>
      {children}
    </Box>
  ),
  hr: () => <Box component="hr" sx={{ my: 2, border: 0, borderTop: 1, borderColor: 'divider' }} />,
  table: ({ children }) => (
    <TableContainer sx={{ my: 1.5, border: 1, borderColor: 'divider', borderRadius: 1.5, maxWidth: '100%' }}>
      {/* Each column as wide as its content (long text wraps at CELL_MAX_WIDTH); a table wider than the
          answer scrolls sideways instead of squeezing every cell. */}
      <Table size="small" sx={[catalogTableSx, { width: 'max-content', minWidth: '100%' }]}>{children}</Table>
    </TableContainer>
  ),
  thead: ({ children }) => <TableHead>{children}</TableHead>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children, align }) => (
    <TableCell align={alignOf(align)}><Box sx={{ maxWidth: CELL_MAX_WIDTH }}>{children}</Box></TableCell>
  ),
  td: ({ children, align }) => (
    <TableCell align={alignOf(align)} sx={{ fontSize: 13 }}>
      <Box sx={{ maxWidth: CELL_MAX_WIDTH, overflowWrap: 'break-word' }}>{children}</Box>
    </TableCell>
  ),
}

export default function AssistantMarkdown({ children }) {
  return (
    <Box sx={{ minWidth: 0, '& p, & li': { overflowWrap: 'anywhere' }, '& > :last-child': { mb: 0 } }}>
      <Markdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {children}
      </Markdown>
    </Box>
  )
}
