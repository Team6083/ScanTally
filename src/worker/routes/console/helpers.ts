import type { Context } from 'hono';
import type { AppBindings } from '../../app-context';
import type { JobsTable } from '../../../db/schema';
import { getSharesForUser } from '../../../db/jobShares';
import { getUsersBySubs } from '../../../db/users';
import { forbidden } from '../../errors';
import { accessFor } from '../../jobAccess';
import type { AccessLevel } from '../../../domain/jobAccess';

interface JobDtoExtras {
  owner: { sub: string; name: string; photoUrl: string | null };
  myAccess: AccessLevel;
}

function jobDto(job: JobsTable, extras: JobDtoExtras) {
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
    owner: extras.owner,
    generalAccess: job.general_access,
    myAccess: extras.myAccess,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    closedAt: job.closed_at,
    closedBySub: job.closed_by_sub,
  };
}

/** Console DTOs for jobs, with owner profile and the session user's access level on each. */
export async function jobDtos(c: Context<AppBindings>, jobs: JobsTable[]) {
  const session = c.get('session');
  if (!session) throw forbidden();
  const db = c.get('db');
  const [owners, shares] = await Promise.all([
    getUsersBySubs(db, jobs.map((j) => j.owner_sub)),
    getSharesForUser(db, session.sub, jobs.map((j) => j.id)),
  ]);
  return jobs.map((job) => {
    const owner = owners.get(job.owner_sub);
    return jobDto(job, {
      owner: {
        sub: job.owner_sub,
        // Owners who never logged in since the directory existed fall back to the creator's name.
        name: owner?.name ?? (job.owner_sub === job.created_by_sub ? job.created_by_name : job.owner_sub),
        photoUrl: owner?.photo_url ?? null,
      },
      myAccess: accessFor(c, job, shares.get(job.id) ?? null),
    });
  });
}

export async function jobDtoOf(c: Context<AppBindings>, job: JobsTable) {
  return (await jobDtos(c, [job]))[0]!;
}
