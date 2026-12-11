import { Navigate } from 'react-router-dom';

import JobMappingsTab from './JobMappingsTab';
import { useJobContext } from './useJobContext';

/** Jobs whose barcodes are the items have no mappings: send a deep link to the summary instead. */
export default function JobMappingsRoute() {
  const { job } = useJobContext();
  if (!job.skuResolution) return <Navigate to="../summary" replace />;
  return <JobMappingsTab />;
}
