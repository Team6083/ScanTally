import { createServer } from 'node:http';
import { once } from 'node:events';
import { exportJWK, generateKeyPair } from 'jose';

const TEST_KID = 'test-key';

interface GlobalSetupContext {
  provide: (key: string, value: unknown) => void;
}

/**
 * A minimal local OIDC provider (discovery + JWKS) for external-API integration tests. Runs in
 * Node (outside the Workers runtime); its port and the signing key are handed to the Workers
 * pool via Vitest's provide()/inject() so test files can mint their own signed test tokens.
 */
export default async function setup({ provide }: GlobalSetupContext) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid: TEST_KID, alg: 'RS256', use: 'sig' };
  const privateJwk = { ...(await exportJWK(privateKey)), kid: TEST_KID, alg: 'RS256', use: 'sig' };

  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const issuer = `http://127.0.0.1:${port}`;

  server.on('request', (req, res) => {
    if (req.url === '/.well-known/openid-configuration') {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/auth`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        }),
      );
      return;
    }
    if (req.url === '/jwks') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  provide('mockOidcIssuer', issuer);
  provide('mockOidcPrivateJwk', privateJwk);

  return async () => {
    await new Promise((resolve) => server.close(resolve));
  };
}
