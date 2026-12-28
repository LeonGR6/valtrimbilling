import { useState } from 'react'
import { Button, Tooltip } from '@mui/material'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import { saveToDisk } from '../../../utils/downloadFile.js'
import { writeXlsx } from '../../../utils/xlsx.js'
import { priceListFileName, priceListSheets } from '../utils/priceListWorkbook.js'

/** Downloads a read as Excel: its Plans, Options and prices, to compare them with the documents. */
export default function PriceListDownloadButton({ item, jobCode, preview = null, excluded, label = 'Download Excel', disabled = false, ...props }) {
  const [state, setState] = useState('ready')

  const download = async () => {
    setState('working')
    try {
      saveToDisk(await writeXlsx(priceListSheets(item, { preview, excluded })), priceListFileName(item, jobCode))
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  return (
    <Tooltip title={state === 'failed' ? 'The Excel could not be created. Try again.' : 'Every Plan, Option and price of this read, to compare with the documents'}>
      <span>
        <Button
          size="small"
          startIcon={<DownloadRoundedIcon />}
          color={state === 'failed' ? 'error' : 'primary'}
          disabled={disabled || state === 'working' || item.rows.length === 0}
          onClick={download}
          sx={{ textTransform: 'none', whiteSpace: 'nowrap' }}
          {...props}
        >
          {label}
        </Button>
      </span>
    </Tooltip>
  )
}
