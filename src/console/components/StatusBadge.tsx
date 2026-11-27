import { Badge } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { JobStatus } from '../api/types';

const PALETTE: Record<JobStatus, string> = { open: 'green', paused: 'yellow', closed: 'gray' };

export default function StatusBadge({ status }: { status: JobStatus }) {
  const { t } = useTranslation();
  return (
    <Badge colorPalette={PALETTE[status]} textTransform="capitalize">
      {t(`console.status.${status}`)}
    </Badge>
  );
}
