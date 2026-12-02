import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  VertexGeminiClient,
  createGeminiClient,
  signServiceAccountJwt,
} from '../../src/worker/clients/gemini.js';

describe('VertexGeminiClient (Vertex AI embeddings & OCR)', () => {
  it('signs a valid RS256 service-account JWT and caches the exchanged bearer token', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const sa = {
      client_email: 'wfdj-vertex-worker@worldfamousdj.iam.gserviceaccount.com',
      private_key: privateKey,
      token_uri: 'https://oauth2.googleapis.com/token',
    };
    const jwt = signServiceAccountJwt(sa, 1_700_000_000);
    assert.equal(jwt.split('.').length, 3);

    const calls: Array<{ url: string; auth?: string | null }> = [];
    let tokenExchanges = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('authorization') });

      if (url === 'https://oauth2.googleapis.com/token') {
        tokenExchanges++;
        return new Response(
          JSON.stringify({ access_token: 'ya29.test-vertex-token', expires_in: 3600 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith(':embedContent')) {
        return new Response(
          JSON.stringify({ embedding: { values: [3, 4] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith(':generateContent')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        views: 42000,
                        likes: 3100,
                        comments: 80,
                        shares: 450,
                        saves: 920,
                        sound_videos: 14,
                        captured_at_text: '2026-12-02',
                        confidence: 0.94,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('not found', { status: 404 });
    };

    const saB64 = Buffer.from(JSON.stringify(sa), 'utf8').toString('base64');
    const client = new VertexGeminiClient({
      projectId: 'worldfamousdj',
      location: 'us-central1',
      outputDimensionality: 2,
      serviceAccountJsonB64: saB64,
      fetchImpl: fakeFetch,
    });

    const textVec = await client.embedText('heavy bass house drop');
    assert.ok(Math.abs(textVec[0]! - 0.6) < 1e-12);
    assert.ok(Math.abs(textVec[1]! - 0.8) < 1e-12);

    const audioVec = await client.embedAudio(Buffer.from('RIFFtest'));
    assert.ok(Math.abs(audioVec[0]! - 0.6) < 1e-12);
    assert.ok(Math.abs(audioVec[1]! - 0.8) < 1e-12);

    const ocr = await client.ocrStatsScreenshot(Buffer.from('png'), 'image/png');
    assert.equal(ocr.views, 42000);
    assert.equal(ocr.saves, 920);

    // Token should have been exchanged only once and reused for all 3 calls
    assert.equal(tokenExchanges, 1);
    assert.equal(
      calls[1]?.url,
      'https://us-central1-aiplatform.googleapis.com/v1/projects/worldfamousdj/locations/us-central1/publishers/google/models/gemini-embedding-2:embedContent',
    );
    assert.equal(calls[1]?.auth, 'Bearer ya29.test-vertex-token');
    assert.equal(
      calls[3]?.url,
      'https://us-central1-aiplatform.googleapis.com/v1/projects/worldfamousdj/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent',
    );
  });

  it('selects VertexGeminiClient automatically when VERTEX_PROJECT_ID is configured', () => {
    const client = createGeminiClient({
      VERTEX_PROJECT_ID: 'worldfamousdj',
      VERTEX_LOCATION: 'global',
    });
    assert.ok(client instanceof VertexGeminiClient);
  });

  it('supports authorized_user ADC refresh-token credentials with zero SA key files', async () => {
    const adc = {
      type: 'authorized_user',
      client_id: 'test-client.apps.googleusercontent.com',
      client_secret: 'test-secret',
      refresh_token: '1//test-refresh-token',
      quota_project_id: 'worldfamousdj',
    };
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'ya29.adc-refreshed', expires_in: 3600 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ embedding: { values: [0, 5] } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const client = new VertexGeminiClient({
      projectId: 'worldfamousdj',
      location: 'global',
      outputDimensionality: 2,
      serviceAccountJsonB64: Buffer.from(JSON.stringify(adc), 'utf8').toString('base64'),
      fetchImpl: fakeFetch,
    });
    const vec = await client.embedText('test adc');
    assert.deepEqual(vec, [0, 1]);
  });
});
