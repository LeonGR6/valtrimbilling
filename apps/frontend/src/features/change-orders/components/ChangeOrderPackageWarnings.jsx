import { Chip, Stack, Tooltip } from '@mui/material'
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded'
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined'

import { changeOrderPackageWarnings } from '../utils/packageOrders.js'

/**
 * What the Package PDF of an Extra / CO would miss, as small chips next to its "Generate package": no Release
 * template (it cannot be generated; the chip opens Documents when `onOpenDocuments` is given) or no PO matched.
 */
export default function ChangeOrderPackageWarnings({ readiness, onOpenDocuments = null, sx }) {
  const warnings = changeOrderPackageWarnings(readiness)
  if (warnings.length === 0) return null

  return (
    <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', rowGap: 0.5, ...sx }}>
      {warnings.map((warning) => {
        const blocking = warning.key === 'release'
        const clickable = blocking && onOpenDocuments
        return (
          <Tooltip key={warning.key} title={clickable ? `${warning.detail} Click to open Documents.` : warning.detail}>
            <Chip
              size="small"
              variant="outlined"
              color={blocking ? 'warning' : 'default'}
              icon={blocking ? <WarningAmberRoundedIcon /> : <InfoOutlinedIcon />}
              label={warning.label}
              onClick={clickable ? onOpenDocuments : undefined}
              sx={{ height: 22, fontWeight: 650 }}
            />
          </Tooltip>
        )
      })}
    </Stack>
  )
}
