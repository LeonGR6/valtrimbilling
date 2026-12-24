import { useState } from 'react'
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import AttachFileRoundedIcon from '@mui/icons-material/AttachFileRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded'
import ScienceOutlinedIcon from '@mui/icons-material/ScienceOutlined'
import UndoRoundedIcon from '@mui/icons-material/UndoRounded'
import { maxRequestedWorkItems } from '../utils/newRequestPrototype.js'
import { formatPdfSize, maxEmailTextCharacters } from '../utils/requestFormValues.js'
import { extractionSummaryText } from '../utils/requestSourceExtraction.js'
import Pill from './Pill.jsx'
import { ControlledTextField, SectionHeading } from './RequestFormFields.jsx'

// The Source email section of the request window: the saved source of a request, or the PDF or
// email text a new one is filled from (M9 block 3, 8 Dec 2026). Moved as it was; its state and
// actions come from useRequestSourceExtraction.
export default function SourceEmailSection({
  control, formMode, visibleErrors, request, isEditMode, isReadOnlyMode, planningLocked, onViewSource,
  source, workItemCount, onIncludeExcludedItem,
}) {
  const {
    sourceInputMode, sourcePdf, sourceEmailText, sourceExtractionError, sourceExtraction, sourceConfidenceLabel,
    excludedSourceItems, includedExcludedItems, isExtractingSource, isAutofillApplying, pdfAutofillReview,
    reapplyExtractedDataStatus, setResetConfirmationOpen, canUndoExtractedDataReset, undoExtractedDataReset,
    extractSourcePdf, extractSourceEmailText, changeSourceInputMode, changeSourceEmailText, acceptSourcePdf,
    removeSourcePdf, typedFormStatus, restoreTypedForm,
  } = source
  const [isPdfDragging, setIsPdfDragging] = useState(false)
  const senderFields = (
    <>
      <ControlledTextField
        control={control}
        name="sourceEmailFrom"
        label="From"
        type="email"
        error={visibleErrors.sourceEmailFrom}
        helperText={visibleErrors.sourceEmailFrom?.message ?? 'Optional'}
        fullWidth
        readOnly={formMode.locks.sourceEmail}
      />
      <ControlledTextField
        control={control}
        name="sourceEmailSubject"
        label="Subject"
        error={visibleErrors.sourceEmailSubject}
        helperText={visibleErrors.sourceEmailSubject?.message ?? 'Optional'}
        fullWidth
        readOnly={formMode.locks.sourceEmail}
      />
    </>
  )
  return (
    <Box>
      <SectionHeading
        title="Source email"
        description={formMode.showsSourceChoice
          ? 'Start here: the PDF or the email text fills in the form below, and is kept with the request.'
          : formMode.saved ? 'The original service email, kept with the request.'
            : 'Start here: the PDF fills in the form below, and is kept with the request.'}
      />
      <Stack spacing={1} sx={{ mt: 2 }}>
        {formMode.showsSourceChoice && (
          <ToggleButtonGroup
            value={sourceInputMode}
            exclusive
            onChange={changeSourceInputMode}
            aria-label="Source email input method"
            size="small"
            sx={{ alignSelf: 'flex-start' }}
          >
            <ToggleButton value="PDF">Upload PDF</ToggleButton>
            <ToggleButton value="EMAIL_TEXT">Email text</ToggleButton>
          </ToggleButtonGroup>
        )}
        {!formMode.showsSourceChoice && senderFields}
        {isEditMode ? (
          <Stack spacing={1}>
            {!isReadOnlyMode && onViewSource && (
              <Button
                variant="outlined"
                startIcon={<AttachFileRoundedIcon />}
                onClick={() => onViewSource(request)}
                sx={{ alignSelf: 'flex-start', maxWidth: '100%' }}
              >
                View source & extraction
              </Button>
            )}
            {!isReadOnlyMode && (
              <Alert severity="info" variant="outlined">
                {planningLocked
                  ? 'The source and its metadata are locked to preserve the original reference.'
                  : 'The original source and its metadata are preserved while editing. The PDF, original email, From and Subject cannot be replaced here.'}
              </Alert>
            )}
            {request.sourceEmail?.attachmentNames?.length > 0 ? (
              <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                {request.sourceEmail.attachmentNames.map((name) => (
                  <Chip
                    key={name}
                    size="small"
                    icon={<PictureAsPdfRoundedIcon />}
                    label={name}
                    variant="outlined"
                  />
                ))}
              </Stack>
            ) : (
              <Chip
                size="small"
                icon={<AttachFileRoundedIcon />}
                label={`${request.sourceEmail?.attachmentCount ?? 0} original attachment${request.sourceEmail?.attachmentCount === 1 ? '' : 's'}`}
                variant="outlined"
                sx={{ alignSelf: 'flex-start' }}
              />
            )}
            {request.sourceEmail?.body && (
              <Accordion disableGutters elevation={0}>
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Typography variant="body2" sx={{ fontWeight: 800 }}>
                    View original email content
                  </Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                    {request.sourceEmail.body}
                  </Typography>
                </AccordionDetails>
              </Accordion>
            )}
          </Stack>
        ) : sourceInputMode === 'PDF' ? (
          <Box
            aria-label="Source email PDF drop zone"
            onDragEnter={(event) => {
              event.preventDefault()
              if (isAutofillApplying) return
              setIsPdfDragging(true)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = isAutofillApplying ? 'none' : 'copy'
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setIsPdfDragging(false)
              }
            }}
            onDrop={(event) => {
              event.preventDefault()
              if (isAutofillApplying) return
              setIsPdfDragging(false)
              acceptSourcePdf(event.dataTransfer.files)
            }}
            sx={{
              border: 2,
              borderStyle: 'dashed',
              borderColor: sourceExtractionError
                ? 'error.main'
                : isPdfDragging ? 'primary.main' : 'divider',
              borderRadius: 2,
              bgcolor: isPdfDragging ? 'action.hover' : 'background.paper',
              p: { xs: 2, sm: 3 },
              textAlign: 'center',
              transition: 'border-color 120ms ease, background-color 120ms ease',
            }}
          >
            <PictureAsPdfRoundedIcon color={isPdfDragging ? 'primary' : 'action'} />
            <Typography sx={{ fontWeight: 800, mt: 0.75 }}>
              Drop the source email PDF here
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25 }}>
              One PDF only · maximum 10 MB
            </Typography>
            <Button
              component="label"
              aria-label={sourcePdf ? 'Replace source email PDF' : 'Choose source email PDF'}
              size="small"
              variant="outlined"
              startIcon={<AttachFileRoundedIcon />}
              sx={{ mt: 1.5 }}
            >
              {sourcePdf ? 'Replace PDF' : 'Choose PDF'}
              <input
                hidden
                type="file"
                accept="application/pdf,.pdf"
                onChange={(event) => {
                  acceptSourcePdf(event.target.files)
                  event.target.value = ''
                }}
              />
            </Button>
          </Box>
        ) : (
          <Stack spacing={1}>
            <TextField
              label="Email content"
              value={sourceEmailText}
              onChange={(event) => changeSourceEmailText(event.target.value)}
              placeholder="Paste the body of the service email here…"
              error={sourceEmailText.length > maxEmailTextCharacters}
              helperText={`${sourceEmailText.length.toLocaleString()} / ${maxEmailTextCharacters.toLocaleString()} characters`}
              multiline
              minRows={8}
              maxRows={18}
              fullWidth
            />
            <Button
              type="button"
              variant="outlined"
              startIcon={<ScienceOutlinedIcon />}
              disabled={isExtractingSource || !sourceEmailText.trim()}
              onClick={() => void extractSourceEmailText()}
              sx={{ alignSelf: 'flex-start' }}
            >
              Analyze and fill form
            </Button>
          </Stack>
        )}
        {/* In a new request the PDF or the text fills these in, so they go after it. */}
        {formMode.showsSourceChoice && <Stack spacing={1} sx={{ pt: 1.5 }}>{senderFields}</Stack>}
        {isExtractingSource && (
          <Alert
            severity="info"
            variant="outlined"
            icon={<CircularProgress size={20} />}
          >
            {sourceInputMode === 'PDF'
              ? 'Uploading the PDF and extracting its text with Mistral OCR. Form fields are temporarily locked to protect your changes…'
              : 'Analyzing the email text with Mistral. Form fields are temporarily locked to protect your changes…'}
          </Alert>
        )}
        {sourceExtractionError && (
          <Alert
            severity="error"
            variant="outlined"
            action={sourceInputMode === 'PDF'
              && sourcePdf
              && !sourceExtraction
              && !isExtractingSource ? (
              <Button
                type="button"
                color="inherit"
                size="small"
                onClick={() => void extractSourcePdf(sourcePdf)}
              >
                Retry
              </Button>
            ) : undefined}
          >
            {sourceExtractionError}
          </Alert>
        )}
        {sourceInputMode === 'PDF' && sourcePdf && (
          <Chip
            icon={<PictureAsPdfRoundedIcon />}
            label={`${sourcePdf.name} · ${formatPdfSize(sourcePdf.size)}`}
            color="success"
            variant="outlined"
            onDelete={removeSourcePdf}
            sx={{
              alignSelf: 'flex-start',
              maxWidth: '100%',
              '& .MuiChip-label': {
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            }}
          />
        )}
        {typedFormStatus === 'REPLACED' && !isExtractingSource && (
          <Alert
            severity="warning"
            variant="outlined"
            action={(
              <Button
                type="button"
                color="inherit"
                size="small"
                startIcon={<UndoRoundedIcon />}
                disabled={isAutofillApplying}
                onClick={restoreTypedForm}
                sx={{ whiteSpace: 'nowrap' }}
              >
                Restore typed values
              </Button>
            )}
          >
            <Typography variant="body2" sx={{ fontWeight: 800 }}>
              Filling the form replaced values that were already typed.
            </Typography>
            <Typography variant="body2" sx={{ mt: 0.5 }}>
              You can bring them back. Changes made to the filled fields since then will be lost.
            </Typography>
          </Alert>
        )}
        {sourceExtraction && (
          <Stack spacing={1}>
            <Alert severity="success" variant="outlined">
              {sourceExtraction.sourceType === 'EMAIL_TEXT' ? (
                'Email text analyzed successfully'
              ) : (
                <>
                  PDF extracted successfully · {sourceExtraction.pageCount}{' '}
                  {sourceExtraction.pageCount === 1 ? 'page' : 'pages'}
                  {sourceConfidenceLabel ? ` · ${sourceConfidenceLabel}` : ''}
                </>
              )}
            </Alert>
            {typedFormStatus === 'RESTORED' ? (
              <Alert severity="info" variant="outlined">
                The typed values are back in the form. The source stays with the request; use Reset
                to extracted data to fill the form from it again.
              </Alert>
            ) : (
              <Alert severity="info" variant="outlined">
                {extractionSummaryText(sourceExtraction, pdfAutofillReview)}
              </Alert>
            )}
            {pdfAutofillReview && (
              <Alert
                severity={pdfAutofillReview.missingFields.length > 0 ? 'warning' : 'success'}
                variant="outlined"
              >
                <Typography variant="body2" sx={{ fontWeight: 800 }}>
                  Form fields were filled from the{' '}
                  {sourceExtraction.sourceType === 'EMAIL_TEXT' ? 'email text' : 'PDF'}.
                  {' '}Review them before creating the request.
                </Typography>
                <Typography variant="body2" sx={{ mt: 0.5 }}>
                  All applicable service items were loaded into this request. You can review,
                  edit, add, or remove them in Requested work items.
                </Typography>
                {pdfAutofillReview.otherVendorCount > 0 && (
                  <Typography variant="body2" sx={{ mt: 0.5 }}>
                    {pdfAutofillReview.otherVendorCount}{' '}
                    {pdfAutofillReview.otherVendorCount === 1 ? 'item was' : 'items were'}
                    {' '}excluded because another vendor is explicitly assigned.
                  </Typography>
                )}
                {pdfAutofillReview.missingFields.length > 0 && (
                  <Typography variant="body2" sx={{ mt: 0.5 }}>
                    Still required: {pdfAutofillReview.missingFields.join(', ')}.
                  </Typography>
                )}
              </Alert>
            )}
            {pdfAutofillReview?.reviewNotes.length > 0 && (
              <Alert severity="warning" variant="outlined">
                <Typography variant="body2" sx={{ fontWeight: 800 }}>
                  Coordinator review
                </Typography>
                <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
                  {pdfAutofillReview.reviewNotes.map((note) => (
                    <Typography component="li" variant="body2" key={note}>
                      {note}
                    </Typography>
                  ))}
                </Box>
              </Alert>
            )}
            {(excludedSourceItems.length > 0 || includedExcludedItems.length > 0) && (
              <Accordion
                disableGutters
                elevation={0}
                sx={{
                  border: 1,
                  borderColor: 'warning.main',
                  borderRadius: 1,
                  '&::before': { display: 'none' },
                }}
              >
                <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 800 }}>
                      Items assigned to another vendor
                    </Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {excludedSourceItems.length} excluded by default
                      {includedExcludedItems.length > 0
                        ? ` · ${includedExcludedItems.length} manually included`
                        : ''}
                    </Typography>
                  </Box>
                </AccordionSummary>
                <AccordionDetails>
                  <Stack spacing={1.25}>
                    <Alert severity="warning" variant="outlined">
                      These items are not part of Valtrim's request unless the coordinator
                      reviews one and includes it manually.
                    </Alert>
                    {excludedSourceItems.map((item) => (
                      <Box
                        key={item.sourceIndex}
                        sx={{
                          border: 1,
                          borderColor: 'divider',
                          borderRadius: 1.5,
                          p: 1.5,
                        }}
                      >
                        <Stack
                          direction={{ xs: 'column', sm: 'row' }}
                          spacing={1}
                          sx={{
                            justifyContent: 'space-between',
                            alignItems: { xs: 'stretch', sm: 'flex-start' },
                          }}
                        >
                          <Box sx={{ minWidth: 0 }}>
                            <Stack
                              direction="row"
                              spacing={0.75}
                              useFlexGap
                              sx={{ flexWrap: 'wrap', mb: 0.5 }}
                            >
                              <Chip size="small" label={`Source item ${item.sourceItemNumber}`} />
                              <Pill dense color="warning" label={item.assignedVendor} />
                            </Stack>
                            <Typography variant="body2">
                              {item.description || item.requestedAction || 'No description provided'}
                            </Typography>
                            {item.location && (
                              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                                Location: {item.location}
                              </Typography>
                            )}
                          </Box>
                          <Button
                            type="button"
                            size="small"
                            variant="outlined"
                            startIcon={<AddRoundedIcon />}
                            disabled={workItemCount >= maxRequestedWorkItems}
                            onClick={() => onIncludeExcludedItem(item)}
                            sx={{ flexShrink: 0, alignSelf: { sm: 'center' } }}
                          >
                            Include item
                          </Button>
                        </Stack>
                      </Box>
                    ))}
                    {excludedSourceItems.length === 0 && (
                      <Alert severity="success" variant="outlined">
                        All originally excluded items have been reviewed and included.
                      </Alert>
                    )}
                  </Stack>
                </AccordionDetails>
              </Accordion>
            )}
            {(pdfAutofillReview || typedFormStatus === 'RESTORED') && (
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1}
                sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
              >
                <Button
                  type="button"
                  color="warning"
                  variant="contained"
                  size="small"
                  startIcon={reapplyExtractedDataStatus === 'loading'
                    ? <CircularProgress color="inherit" size={16} />
                    : <RestartAltRoundedIcon />}
                  disabled={reapplyExtractedDataStatus === 'loading'}
                  onClick={() => setResetConfirmationOpen(true)}
                >
                  {reapplyExtractedDataStatus === 'loading'
                    ? 'Resetting…'
                    : 'Reset to extracted data'}
                </Button>
                {canUndoExtractedDataReset && (
                  <Button
                    type="button"
                    color="info"
                    variant="outlined"
                    size="small"
                    startIcon={<UndoRoundedIcon />}
                    onClick={undoExtractedDataReset}
                  >
                    Undo reset
                  </Button>
                )}
                {reapplyExtractedDataStatus === 'success' && (
                  <Chip color="success" label="Extracted data restored" size="small" />
                )}
                {reapplyExtractedDataStatus === 'undone' && (
                  <Chip color="info" label="Previous edits restored" size="small" />
                )}
              </Stack>
            )}
            <Accordion
              disableGutters
              elevation={0}
              sx={{
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
                '&::before': { display: 'none' },
              }}
            >
              <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
                <Box>
                  <Typography variant="body2" sx={{ fontWeight: 800 }}>
                    Technical details
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    Source text and structured JSON for troubleshooting
                  </Typography>
                </Box>
              </AccordionSummary>
              <AccordionDetails>
                <Stack spacing={1}>
                  <TextField
                    label={sourceExtraction.sourceType === 'EMAIL_TEXT'
                      ? 'Analyzed email text'
                      : 'Extracted PDF text'}
                    value={sourceExtraction.text}
                    helperText="Reference only · the mapped fields above remain editable and nothing is saved yet."
                    multiline
                    minRows={6}
                    maxRows={14}
                    fullWidth
                    slotProps={{ htmlInput: { readOnly: true } }}
                  />
                  <TextField
                    label="Structured source data"
                    value={JSON.stringify(sourceExtraction.structuredData, null, 2)}
                    helperText="Reference only · use this JSON to verify the automatic mapping."
                    multiline
                    minRows={8}
                    maxRows={18}
                    fullWidth
                    slotProps={{ htmlInput: { readOnly: true } }}
                  />
                </Stack>
              </AccordionDetails>
            </Accordion>
          </Stack>
        )}
      </Stack>
    </Box>
  )
}
