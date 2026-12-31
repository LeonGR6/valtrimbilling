import { IconButton, Tooltip } from '@mui/material'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'

/** Opens the PDF of an order. Red: it is saved here; grey: it would be downloaded. */
export default function KbPdfButton({ order, onOpen }) {
  const saved = Boolean(order.file?.id)
  const label = saved ? 'Open the PDF' : 'PDF not downloaded yet'
  return (
    <Tooltip title={order.file?.outdated ? 'The order changed after this PDF' : label}>
      <IconButton
        size="small" aria-label={`${label}, order ${order.orderNumber}`}
        onClick={(event) => { event.stopPropagation(); onOpen(order.orderNumber) }}
        sx={{ color: !saved ? 'text.disabled' : order.file.outdated ? 'warning.main' : 'error.main' }}
      >
        <PictureAsPdfRoundedIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  )
}
