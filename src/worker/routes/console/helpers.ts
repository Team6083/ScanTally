import { getJob } from '../../../db/jobs';
import type { JobsTable } from '../../../db/schema';
import type { Db } from '../../../db/client';
import { notFound } from '../../errors';

export async function requireJob(db: Db, id: string | undefined): Promise<JobsTable> {
  const job = id ? await getJob(db, id) : undefined;
  if (!job) throw notFound('Job not found');
  return job;
}

export function jobDto(job: JobsTable) {
  return {
    id: job.id,
    name: job.name,
    description: job.description,
    status: job.status,
    normalizeUpcEan: job.normalize_upc_ean === 1,
    skuResolution: job.sku_resolution === 1,
    locationSwitching: job.location_switching === 1,
    duplicateWarning: job.duplicate_warning === 1,
    quantityInput: job.quantity_input === 1,
    archived: job.archived === 1,
    createdBySub: job.created_by_sub,
    createdByName: job.created_by_name,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    closedAt: job.closed_at,
    closedBySub: job.closed_by_sub,
  };
}
