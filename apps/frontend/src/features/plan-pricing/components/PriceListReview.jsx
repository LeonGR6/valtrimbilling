import { useMemo, useState } from 'react'
import {
  Alert,
  Box,
  Button,
  Chip,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from '@mui/material'
import { billingTermEntries, methodLabel, notInDocuments, reviewRows } from '../utils/priceListImport.js'
import PriceListDownloadButton from './PriceListDownloadButton.jsx'
import PriceListRows from './PriceListRows.jsx'

// The review of a read: its prices next to the Job's, what the checks found, the billing terms and
// what was left out. Nothing here saves; the dialog around it applies the rows that are kept.

const LEVEL_COLORS = { error: 'error', warning: 'warning', info: 'info' }

function LevelChip({ level }) {
  return <Chip size="small" color={LEVEL_COLORS[level] ?? 'default'} variant="outlined" label={level} sx={{ textTransform: 'capitalize', minWidth: 72 }} />
}

function FindingsList({ item }) {
  const findings = [
    ...item.checks.map((finding) => ({ ...finding, by: 'Code' })),
    ...item.findings.map((finding) => ({ ...finding, by: 'Reader' })),
  ].sort((a, b) => ['error', 'warning', 'info'].indexOf(a.level) - ['error', 'warning', 'info'].indexOf(b.level))
  return (
    <Stack spacing={2}>
      {item.questions.length > 0 && (
        <Alert severity="info">
          <Typography variant="subtitle2">Questions for Valtrim</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {item.questions.map((question, index) => <li key={index}><Typography variant="body2">{question}</Typography></li>)}
          </Box>
          <Typography variant="caption">Answer them in the Job settings notes and read again, or decide row by row here.</Typography>
        </Alert>
      )}
      {item.readFiles.length > 0 && (
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>Files, as the reader identified them</Typography>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>File</TableCell>
                <TableCell>Type</TableCell>
                <TableCell>Date / revision</TableCell>
                <TableCell>Used for</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {item.readFiles.map((file, index) => (
                <TableRow key={index}>
                  <TableCell>{file.name}</TableCell>
                  <TableCell>{file.type}</TableCell>
                  <TableCell>{file.date}</TableCell>
                  <TableCell>{file.used_for}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>What the checks found</Typography>
        {findings.length === 0 ? (
          <Typography variant="body2" color="textSecondary">No findings.</Typography>
        ) : (
          <Table size="small">
            <TableBody>
              {findings.map((finding, index) => (
                <TableRow key={index}>
                  <TableCell sx={{ width: 90 }}><LevelChip level={finding.level} /></TableCell>
                  <TableCell sx={{ width: 70 }}><Typography variant="caption" color="textSecondary">{finding.by}</Typography></TableCell>
                  <TableCell sx={{ width: 200 }}>{finding.where}</TableCell>
                  <TableCell>{finding.message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Box>
    </Stack>
  )
}

function TermsTable({ terms }) {
  return (
    <Stack spacing={1}>
      <Typography variant="body2" color="textSecondary">
        What the documents say about billing, for comparing with the Builder Billing Setup. Nothing here is saved to the setup.
      </Typography>
      <Table size="small">
        <TableBody>
          {billingTermEntries(terms).map((entry) => (
            <TableRow key={entry.key}>
              <TableCell sx={{ width: 200, fontWeight: 600 }}>{entry.label}</TableCell>
              <TableCell sx={{ whiteSpace: 'pre-wrap' }}>{entry.value || '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Stack>
  )
}

function SimpleList({ rows, empty, columns }) {
  if (rows.length === 0) return <Typography variant="body2" color="textSecondary">{empty}</Typography>
  return (
    <Table size="small">
      <TableHead>
        <TableRow>{columns.map((column) => <TableCell key={column.key}>{column.label}</TableCell>)}</TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row, index) => (
          <TableRow key={index}>{columns.map((column) => <TableCell key={column.key}>{row[column.key] ?? ''}</TableCell>)}</TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** What to look at before applying, in one notice: prices with errors, an AI read, and findings no price shows. */
function BeforeApplying({ blockedCount, byAi, findings, onOpen }) {
  const pending = findings.filter((finding) => finding.level !== 'info')
  if (blockedCount === 0 && !byAi && pending.length === 0) return null
  const places = [...new Set(pending.map((finding) => finding.where).filter(Boolean))]
  const isError = blockedCount > 0 || pending.some((finding) => finding.level === 'error')
  return (
    <Alert
      severity={isError ? 'error' : 'warning'}
      sx={{ flexShrink: 0 }}
      action={pending.length > 0 && (
        <Button color="inherit" size="small" onClick={onOpen} sx={{ textTransform: 'none', whiteSpace: 'nowrap' }}>See findings</Button>
      )}
    >
      {blockedCount > 0 && (
        <Box>
          {blockedCount} {blockedCount === 1 ? 'price has' : 'prices have'} errors and {blockedCount === 1 ? 'is' : 'are'} left out. Fix the documents or the Job settings and read again, or apply without {blockedCount === 1 ? 'it' : 'them'}.
        </Box>
      )}
      {byAi && <Box>The AI read these prices: check the ones under To review, especially from scans.</Box>}
      {pending.length > 0 && (
        <Box>
          {pending.length} {pending.length === 1 ? 'finding' : 'findings'} to check before applying: {places.slice(0, 6).join(', ')}
          {places.length > 6 ? ` and ${places.length - 6} more` : ''}.
        </Box>
      )}
    </Alert>
  )
}

export default function PriceListReview({ item, jobCode, preview, previewLoading, previewError, excluded, setExcluded }) {
  const [tab, setTab] = useState('rows')
  const rows = useMemo(() => reviewRows(item.rows, preview), [item.rows, preview])
  const blockedCount = rows.filter((row) => row.blocked).length
  const { missing, onlyOptions } = notInDocuments(rows, preview)
  const files = item.files.map((file) => file.name)
  // What a price already says next to it is not repeated in the notice.
  const rowMessages = new Set(rows.flatMap((row) => row.flags.map((flag) => flag.message)))
  const findings = [...item.checks, ...item.findings].filter((finding) => !rowMessages.has(finding.message))

  return (
    <Stack spacing={2} sx={{ flex: 1, minHeight: { md: 0 } }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' }, flexShrink: 0 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap title={files.join('\n')} sx={{ fontWeight: 600 }}>
            {files.length === 1 ? files[0] : `${files.length} files: ${files.join(', ')}`}
          </Typography>
          <Typography variant="body2" color="textSecondary">
            {methodLabel(item.method)}{item.model ? ` (${item.model})` : ''}
          </Typography>
        </Box>
        <Box sx={{ flexShrink: 0 }}>
          <PriceListDownloadButton
            item={item}
            jobCode={jobCode}
            preview={preview}
            excluded={excluded}
            disabled={previewLoading}
            variant="outlined"
          />
        </Box>
      </Stack>
      {previewError && <Alert severity="error" sx={{ flexShrink: 0 }}>{previewError}</Alert>}
      {tab === 'rows' && (
        <BeforeApplying
          blockedCount={blockedCount}
          byAi={item.method === 'ai' || item.method === 'code_and_ai'}
          findings={findings}
          onOpen={() => setTab('findings')}
        />
      )}

      <Tabs value={tab} onChange={(_, value) => setTab(value)} variant="scrollable" sx={{ flexShrink: 0, borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="rows" label="Prices" sx={{ textTransform: 'none' }} />
        <Tab value="findings" label={`Findings (${item.checks.length + item.findings.length + item.questions.length})`} sx={{ textTransform: 'none' }} />
        <Tab value="terms" label="Billing terms" sx={{ textTransform: 'none' }} />
        <Tab value="removed" label={`Left out by the reader (${item.removed.length})`} sx={{ textTransform: 'none' }} />
        {(missing.length > 0 || tab === 'missing') && (
          <Tab value="missing" label={`Not in the documents (${missing.length})`} sx={{ textTransform: 'none' }} />
        )}
      </Tabs>

      {tab === 'rows' ? (
        <PriceListRows rows={rows} files={item.files} compared={Boolean(preview)} excluded={excluded} setExcluded={setExcluded} />
      ) : (
        <Box sx={{ flex: { md: 1 }, minHeight: 0, overflow: 'auto' }}>
          {tab === 'findings' && <FindingsList item={item} />}
          {tab === 'terms' && <TermsTable terms={item.billingTerms} />}
          {tab === 'removed' && (
            <SimpleList
              rows={item.removed}
              empty="The reader left nothing out."
              columns={[
                { key: 'option', label: 'OPT #' },
                { key: 'description', label: 'Description' },
                { key: 'plan', label: 'Plans' },
                { key: 'reason', label: 'Why' },
              ]}
            />
          )}
          {tab === 'missing' && (
            <Stack spacing={1}>
              <Typography variant="body2" color="textSecondary">
                Plans the documents do not mention, and Options of the Plans they do mention that no price matches. Applying never deletes them.
              </Typography>
              {onlyOptions && (
                <Typography variant="body2" color="textSecondary">
                  The documents have no base price for some Plans: the Options the Job charges for there and the documents do not mention are under Findings.
                </Typography>
              )}
              <SimpleList
                rows={missing.map((entry) => ({ ...entry, kind: entry.kind === 'plan' ? 'Plan' : 'Option' }))}
                empty="Everything the Job has is in the documents."
                columns={[
                  { key: 'kind', label: 'What' },
                  { key: 'plan', label: 'Plan' },
                  { key: 'option', label: 'OPT #' },
                  { key: 'description', label: 'Description' },
                ]}
              />
            </Stack>
          )}
        </Box>
      )}
    </Stack>
  )
}
