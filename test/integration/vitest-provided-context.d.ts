import type { JWK } from 'jose';

declare module 'vitest' {
  export interface ProvidedContext {
    mockOidcIssuer: string;
    mockOidcPrivateJwk: JWK;
  }
}

export {};
