import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  FormHelperText,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded'
import {
  maxRequestedWorkItemDescriptionCharacters,
  maxRequestedWorkItems,
  maxServiceDurationMinutes,
  prototypeServiceTaskOptions,
  prototypeWorkTypeOptions,
  serviceKindOptions,
} from '../utils/newRequestPrototype.js'
import { planningForTask } from '../utils/customerServicePlanning.js'
import {
  duplicateWorkItemsText,
  durationHelperText,
  workItemDescriptionCounter,
} from '../utils/requestWorkItems.js'
import { repeatedWorkItemsText, workItemSourceText } from '../utils/repeatedWorkItems.js'
import { ControlledTextField, SectionHeading, SelectField } from './RequestFormFields.jsx'

// Where the import read a work: the email text, a PDF or a photo.
function WorkItemSource({ sources, sx }) {
  if (!sources) return null
  return (
    <Typography variant="caption" component="p" sx={{ color: 'text.secondary', overflowWrap: 'anywhere', ...sx }}>
      Source: {workItemSourceText(sources)}
    </Typography>
  )
}

// The Service request section of the request window: classification, work items, duration,
// crew and internal notes (M9 block 5, 8 Dec 2026). Moved as it was; the window keeps the form
// and the item list, and this section shows them.
export default function ServiceRequestSection({
  control, setValue, formMode, visibleErrors, isFormDataReadOnly, isReadOnlyMode, planningLocked, fullScreen,
  showPlanningSuggestions, requestedWorkItems, describedWorkItemCount, suggestedGeneralFixDuration,
  duplicateRequestedWorkItems, repeatedWorkItems, workItemSources, expandedWorkItemIndex, onExpandedWorkItemChange, selectedServiceTask,
  isDurationManuallyOverridden, onDurationManuallyOverriddenChange, onUpdateWorkItem, onRemoveWorkItem,
  onAddWorkItem, workItemDescriptionRefs, workItemsSectionRef, addWorkItemButtonRef,
}) {
  return (
    <Box>
      <SectionHeading
        title="Service request"
        description={isFormDataReadOnly
          ? 'Service classification, requested work and planning requirements.'
          : 'Choose a common task to load its planning time and crew. Both values remain editable.'}
      />
      {showPlanningSuggestions && (
        <Alert severity="info" sx={{ mt: 1.5 }}>
          Missing service details were suggested from the work and selected task. Review and save the changes.
        </Alert>
      )}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2 }}>
        <SelectField
          control={control}
          name="serviceKind"
          label="Service kind"
          options={serviceKindOptions}
          error={visibleErrors.serviceKind}
          readOnly={isFormDataReadOnly}
        />
        <SelectField
          control={control}
          name="workType"
          label="Work type"
          options={prototypeWorkTypeOptions}
          error={visibleErrors.workType}
          helperText="Choose Multiple work types when the included items belong to different categories."
          readOnly={isFormDataReadOnly}
        />
      </Stack>
      <Box sx={{ mt: 1 }}>
        <SelectField
          control={control}
          name="serviceTask"
          label="Service task"
          options={prototypeServiceTaskOptions}
          error={visibleErrors.serviceTask}
          onValueChange={(value) => {
            const planning = planningForTask(value, describedWorkItemCount)
            onDurationManuallyOverriddenChange(false)
            setValue('estimatedDurationMinutes', planning.estimatedDurationMinutes ?? '', {
              shouldDirty: true,
              shouldValidate: true,
            })
            setValue('crewSize', planning.crewSize ?? '', {
              shouldDirty: true,
              shouldValidate: true,
            })
          }}
          readOnly={isFormDataReadOnly}
        />
      </Box>
      <Box ref={workItemsSectionRef} tabIndex={-1} sx={{ mt: 0.5, mb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
            Work items
          </Typography>
          <Chip
            label={`${requestedWorkItems.length} ${requestedWorkItems.length === 1 ? 'item' : 'items'}`}
            size="small"
            variant="outlined"
          />
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.25 }}>
          {isFormDataReadOnly
            ? 'Repairs or replacements included in this request.'
            : 'Add each repair or replacement as a separate item.'}
        </Typography>
      </Box>
      {repeatedWorkItems.length > 0 && (
        <Alert severity="warning" variant="outlined" sx={{ mb: 1.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>Some work items may be repeated</Typography>
          <Typography variant="body2">
            The email describes the same work in more than one place.{' '}
            {isFormDataReadOnly
              ? 'If they are the same, select Edit request and delete the extra ones. If not, leave them as they are.'
              : 'If they are the same, delete the extra ones. If not, leave them as they are.'}
          </Typography>
          <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
            {repeatedWorkItems.map((group) => (
              <Typography component="li" variant="body2" key={group[0].itemNumber} sx={{ overflowWrap: 'anywhere' }}>
                {repeatedWorkItemsText(group)}
              </Typography>
            ))}
          </Box>
        </Alert>
      )}
      {fullScreen ? (
        <Stack spacing={1.25} aria-label="Requested work items">
          {requestedWorkItems.map((item, itemIndex) => {
            const itemDescriptionError = visibleErrors.requestedWorkItems?.[itemIndex]?.description
            const itemHasError = Boolean(itemDescriptionError)

            return (
              <Accordion
                key={item.id}
                expanded={expandedWorkItemIndex === itemIndex}
                onChange={(_, isExpanded) => {
                  onExpandedWorkItemChange(isExpanded ? itemIndex : null)
                }}
                disableGutters
                elevation={0}
                sx={{
                  border: 1,
                  borderColor: itemHasError ? 'error.main' : 'divider',
                  borderRadius: 1.5,
                  '&::before': { display: 'none' },
                  '&:not(:last-of-type)': { borderRadius: 1.5 },
                }}
              >
                <AccordionSummary
                  expandIcon={<ExpandMoreRoundedIcon />}
                  aria-controls={`work-item-${itemIndex}-content`}
                  id={`work-item-${itemIndex}-header`}
                  // Without it a long description pushes the arrow off a phone's screen (finding 34).
                  sx={{ '& .MuiAccordionSummary-content': { minWidth: 0 } }}
                >
                  <Box sx={{ minWidth: 0, width: '100%', pr: 1 }}>
                    <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                      <Typography
                        variant="subtitle2"
                        sx={{ fontWeight: 800, color: itemHasError ? 'error.main' : 'text.primary' }}
                      >
                        Item #{item.itemNumber}
                      </Typography>
                      {item.materialRequired && (
                        <Chip label="Material" size="small" variant="outlined" />
                      )}
                      {item.chargeable && (
                        <Chip label="Chargeable" size="small" variant="outlined" />
                      )}
                    </Stack>
                    <Typography variant="body2" sx={{ color: 'text.secondary' }} noWrap>
                      {item.description || 'Description pending'}
                    </Typography>
                  </Box>
                </AccordionSummary>
                <AccordionDetails id={`work-item-${itemIndex}-content`}>
                  <TextField
                    label="Work description"
                    required
                    value={item.description}
                    inputRef={(node) => {
                      if (node) workItemDescriptionRefs.current.set(item.id, node)
                      else workItemDescriptionRefs.current.delete(item.id)
                    }}
                    onChange={(event) => onUpdateWorkItem(itemIndex, {
                      description: event.target.value,
                    })}
                    error={itemHasError}
                    helperText={itemDescriptionError?.message ?? workItemDescriptionCounter(item.description)}
                    multiline
                    minRows={3}
                    size="small"
                    fullWidth
                    slotProps={{
                      htmlInput: {
                        maxLength: maxRequestedWorkItemDescriptionCharacters,
                        ...(isFormDataReadOnly ? { readOnly: true } : {}),
                      },
                    }}
                  />
                  <WorkItemSource sources={workItemSources.get(item.id)} sx={{ mx: 1.75, mt: 0.5 }} />
                  <Stack
                    direction="row"
                    sx={{ mt: 0.5, flexWrap: 'wrap', columnGap: 2 }}
                  >
                    <FormControlLabel
                      control={(
                        <Checkbox
                          checked={item.materialRequired}
                          onChange={(event) => onUpdateWorkItem(itemIndex, {
                            materialRequired: event.target.checked,
                          })}
                          size="small"
                          disabled={isFormDataReadOnly}
                        />
                      )}
                      label="Material needed"
                    />
                    <FormControlLabel
                      control={(
                        <Checkbox
                          checked={item.chargeable}
                          onChange={(event) => onUpdateWorkItem(itemIndex, {
                            chargeable: event.target.checked,
                          })}
                          size="small"
                          disabled={isFormDataReadOnly}
                        />
                      )}
                      label="Chargeable"
                    />
                  </Stack>
                  {!isFormDataReadOnly && (
                  <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 0.5 }}>
                    <Button
                      type="button"
                      color="error"
                      size="small"
                      startIcon={<DeleteOutlineRoundedIcon fontSize="small" />}
                      onClick={() => onRemoveWorkItem(itemIndex)}
                      disabled={requestedWorkItems.length <= 1}
                    >
                      Delete item
                    </Button>
                  </Box>
                  )}
                </AccordionDetails>
              </Accordion>
            )
          })}
        </Stack>
      ) : (
        <TableContainer
          sx={{
            border: 1,
            borderColor: visibleErrors.requestedWorkItems ? 'error.main' : 'divider',
            borderRadius: 1,
            maxHeight: 460,
          }}
        >
          <Table stickyHeader size="small" aria-label="Requested work items">
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 90 }}>Item #</TableCell>
                <TableCell>Work description</TableCell>
                <TableCell align="center" sx={{ width: 100 }}>Material</TableCell>
                <TableCell align="center" sx={{ width: 110 }}>Chargeable</TableCell>
                {!isFormDataReadOnly && (
                  <TableCell align="center" sx={{ width: 70 }}>Actions</TableCell>
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {requestedWorkItems.map((item, itemIndex) => {
                const itemDescriptionError = visibleErrors.requestedWorkItems?.[itemIndex]?.description

                return (
                  <TableRow key={item.id}>
                    <TableCell>{item.itemNumber}</TableCell>
                    <TableCell>
                      <TextField
                        value={item.description}
                        inputRef={(node) => {
                          if (node) workItemDescriptionRefs.current.set(item.id, node)
                          else workItemDescriptionRefs.current.delete(item.id)
                        }}
                        onChange={(event) => onUpdateWorkItem(itemIndex, {
                          description: event.target.value,
                        })}
                        required
                        error={Boolean(itemDescriptionError)}
                        helperText={itemDescriptionError?.message ?? workItemDescriptionCounter(item.description)}
                        multiline
                        minRows={2}
                        size="small"
                        fullWidth
                        slotProps={{
                          htmlInput: {
                            'aria-label': `Work description for item ${item.itemNumber}`,
                            maxLength: maxRequestedWorkItemDescriptionCharacters,
                            ...(isFormDataReadOnly ? { readOnly: true } : {}),
                          },
                        }}
                      />
                      <WorkItemSource sources={workItemSources.get(item.id)} sx={{ mx: 1.75 }} />
                    </TableCell>
                    <TableCell align="center">
                      <Checkbox
                        checked={item.materialRequired}
                        onChange={(event) => onUpdateWorkItem(itemIndex, {
                          materialRequired: event.target.checked,
                        })}
                        slotProps={{ input: {
                          'aria-label': `Material required for item ${item.itemNumber}`,
                        } }}
                        disabled={isFormDataReadOnly}
                      />
                    </TableCell>
                    <TableCell align="center">
                      <Checkbox
                        checked={item.chargeable}
                        onChange={(event) => onUpdateWorkItem(itemIndex, {
                          chargeable: event.target.checked,
                        })}
                        slotProps={{ input: {
                          'aria-label': `Chargeable item ${item.itemNumber}`,
                        } }}
                        disabled={isFormDataReadOnly}
                      />
                    </TableCell>
                    {!isFormDataReadOnly && <TableCell align="center">
                      <IconButton
                        color="error"
                        size="small"
                        aria-label={`Delete item ${item.itemNumber}`}
                        onClick={() => onRemoveWorkItem(itemIndex)}
                        disabled={requestedWorkItems.length <= 1}
                      >
                        <DeleteOutlineRoundedIcon fontSize="small" />
                      </IconButton>
                    </TableCell>}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <FormHelperText error={Boolean(visibleErrors.requestedWorkItems)} sx={{ mx: 1.75 }}>
        {visibleErrors.requestedWorkItems?.message ?? ' '}
      </FormHelperText>
      {!isFormDataReadOnly && duplicateRequestedWorkItems.length > 0 && (
        <Alert severity="warning" variant="outlined" sx={{ mb: 1.5 }}>
          Possible duplicate descriptions in{' '}
          {duplicateWorkItemsText(duplicateRequestedWorkItems)}. Review them before creating the request. This warning does not block submission.
        </Alert>
      )}
      {!isFormDataReadOnly && <Button
        ref={addWorkItemButtonRef}
        type="button"
        variant="outlined"
        startIcon={<AddRoundedIcon />}
        onClick={onAddWorkItem}
        disabled={requestedWorkItems.length >= maxRequestedWorkItems}
        sx={{ mb: 2 }}
      >
        Add work item
      </Button>}
      {!isFormDataReadOnly && requestedWorkItems.length >= maxRequestedWorkItems && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: -1.5, mb: 2 }}>
          Maximum of {maxRequestedWorkItems} work items reached.
        </Typography>
      )}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 1 }}>
        <ControlledTextField
          control={control}
          name="estimatedDurationMinutes"
          label="Estimated duration (minutes)"
          type="number"
          error={visibleErrors.estimatedDurationMinutes}
          helperText={visibleErrors.estimatedDurationMinutes?.message ?? durationHelperText({
            planningLocked,
            serviceTask: selectedServiceTask,
            manualDuration: isDurationManuallyOverridden,
            describedCount: describedWorkItemCount,
          })}
          onValueChange={() => {
            if (selectedServiceTask === 'GENERAL_FIX') {
              onDurationManuallyOverriddenChange(true)
            }
          }}
          fullWidth
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: 15, max: maxServiceDurationMinutes, step: 1 },
          }}
          readOnly={isFormDataReadOnly}
        />
        <ControlledTextField
          control={control}
          name="crewSize"
          label="Crew required"
          type="number"
          error={visibleErrors.crewSize}
          helperText={visibleErrors.crewSize?.message ?? (planningLocked
            ? 'Locked · existing planning is preserved' : 'Suggested by the selected task · editable')}
          fullWidth
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { min: 1, max: 10, step: 1 },
          }}
          readOnly={isFormDataReadOnly}
        />
      </Stack>
      {!isFormDataReadOnly && selectedServiceTask === 'GENERAL_FIX' && isDurationManuallyOverridden && (
        <Button
          type="button"
          size="small"
          onClick={() => {
            setValue('estimatedDurationMinutes', suggestedGeneralFixDuration, {
              shouldDirty: true,
              shouldValidate: true,
            })
            onDurationManuallyOverriddenChange(false)
          }}
          sx={{ mt: -0.5, mb: 0.5 }}
        >
          Use suggested duration ({suggestedGeneralFixDuration} min)
        </Button>
      )}
      <ControlledTextField
        control={control}
        name="internalNotes"
        label="Internal notes"
        error={visibleErrors.internalNotes}
        helperText={visibleErrors.internalNotes?.message ?? 'Optional · not shown to the customer'}
        fullWidth
        sx={{ mt: 1 }}
        readOnly={formMode.locks.internalNotes}
      />
      {!isReadOnlyMode && <Alert severity="info" variant="outlined" sx={{ mt: 2 }}>
        Duration and crew are used for Valtrim route planning. The customer still receives a
        two-hour proposal and can accept it or reject it and request another date.
      </Alert>}
    </Box>
  )
}
