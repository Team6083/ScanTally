import { Badge } from '@chakra-ui/react';
import type { JobStatus } from '../api/types';

const PALETTE: Record<JobStatus, string> = { open: 'green', paused: 'yellow', closed: 'gray' };

export default function StatusBadge({ status }: { status: JobStatus }) {
  return (
    <Badge colorPalette={PALETTE[status]} textTransform="capitalize">
      {status}
    </Badge>
  );
}
