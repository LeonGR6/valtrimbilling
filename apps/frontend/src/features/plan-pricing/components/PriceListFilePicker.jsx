import { useRef } from 'react'
import { Box, Button, IconButton, Stack, Typography } from '@mui/material'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded'
import { PRICE_LIST_ACCEPT, PRICE_LIST_MAX_FILES, priceListFileProblem } from '../utils/priceListImport.js'

/** Where a Job's pricing documents are dropped or chosen, and the list of the ones picked. */
export default function PriceListFilePicker({ files, setFiles, busy, prompt }) {
  const inputRef = useRef(null)
  const addFiles = (list) => {
    const added = Array.from(list ?? [])
    setFiles((current) => {
      const names = new Set(current.map((file) => `${file.name}:${file.size}`))
      return [...current, ...added.filter((file) => !names.has(`${file.name}:${file.size}`))].slice(0, PRICE_LIST_MAX_FILES)
    })
  }

  return (
    <Stack spacing={2}>
      <Box
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          if (!busy) addFiles(event.dataTransfer.files)
        }}
        sx={{
          border: '1px dashed',
          borderColor: 'divider',
          borderRadius: 2,
          p: 3,
          textAlign: 'center',
          bgcolor: 'action.hover',
        }}
      >
        <UploadFileRoundedIcon color="action" />
        <Typography variant="body2" sx={{ mt: 1 }}>{prompt}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          PDF, Excel (.xlsx), CSV or images · up to {PRICE_LIST_MAX_FILES} files, 25 MB each
        </Typography>
        <Button
          size="small"
          variant="outlined"
          sx={{ mt: 1.5, textTransform: 'none' }}
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          Choose files
        </Button>
        <input
          ref={inputRef}
          hidden
          type="file"
          multiple
          accept={PRICE_LIST_ACCEPT}
          onChange={(event) => {
            addFiles(event.target.files)
            event.target.value = ''
          }}
        />
      </Box>

      {files.length > 0 && (
        <Stack spacing={0.5}>
          {files.map((file, index) => {
            const problem = priceListFileProblem(file)
            return (
              <Stack key={`${file.name}-${index}`} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }} noWrap title={file.name}>
                  {file.name}
                </Typography>
                <Typography variant="caption" color={problem ? 'error' : 'text.secondary'}>
                  {problem ?? `${Math.max(1, Math.round(file.size / 1024))} KB`}
                </Typography>
                <IconButton
                  size="small"
                  aria-label={`Remove ${file.name}`}
                  disabled={busy}
                  onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
                >
                  <CloseRoundedIcon fontSize="small" />
                </IconButton>
              </Stack>
            )
          })}
        </Stack>
      )}
    </Stack>
  )
}
