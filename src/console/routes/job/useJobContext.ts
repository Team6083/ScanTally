import { useOutletContext } from 'react-router-dom';
import type { JobDto, MeResponse } from '../../api/types';

export interface JobOutletContext {
  job: JobDto;
  session: MeResponse | undefined;
}

export const useJobContext = () => useOutletContext<JobOutletContext>();
