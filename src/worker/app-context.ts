import type { Db } from '../db/client';
import type { Env } from '../shared/env';
import type { ApiCallerKind } from '../auth/roles';

export interface ConsoleSession {
  sub: string;
  name: string;
  photoUrl?: string;
  roles: string[];
  csrfToken: string;
}

export interface ApiCaller {
  sub: string;
  roles: string[];
  /** service: full read access. user: a person with their own token, scoped by job access. */
  kind: ApiCallerKind;
  isAdmin: boolean;
}

export interface Variables {
  db: Db;
  requestId: string;
  session?: ConsoleSession;
  /** sessions.id of the authenticated console request. */
  sessionId?: string;
  /** Set by scanner auth once a token resolves to a job, so logs never carry the raw token. */
  logJobId?: string;
  /** Set by external API auth. */
  apiCaller?: ApiCaller;
}

export interface AppBindings {
  Bindings: Env;
  Variables: Variables;
}
