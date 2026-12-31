import { useParams } from 'react-router-dom'

import { ArCheckReview } from '../../features/ar'

export default function ArCheckPage() {
  const checkId = Number(useParams().checkId)
  return <ArCheckReview key={checkId} checkId={checkId} />
}
