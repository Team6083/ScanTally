import type { Db } from '../db/client';
import type { Env } from '../shared/env';

export interface ConsoleSession {
  sub: string;
  name: string;
  roles: string[];
  csrfToken: string;
}

export interface Variables {
  db: Db;
  requestId: string;
  session?: ConsoleSession;
  /** Set by scanner auth once a token resolves to a job, so logs never carry the raw token. */
  logJobId?: string;
}

export interface AppBindings {
  Bindings: Env;
  Variables: Variables;
}
