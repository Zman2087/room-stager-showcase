import { describe, it, expect, vi, afterEach } from 'vitest';
import { checkLink } from '../../worker/links.js';
import { upstream } from './helpers.js';

afterEach(() => vi.restoreAllMocks());

describe('checkLink', () => {
  it('treats a redirect to the store home page as gone', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      upstream([
        [
          (u) => u === 'https://www.myer.com.au/p/old',
          () => new Response(null, { status: 301, headers: { location: '/' } }),
        ],
        [(u) => u === 'https://www.myer.com.au/', () => new Response('<title>Myer</title>')],
      ]),
    );
    expect(await checkLink('https://www.myer.com.au/p/old')).toEqual({ status: 'gone' });
  });

  it('with html: true, drops pages that are not HTML and reads the title otherwise', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      upstream([
        [
          (u) => u.endsWith('/img'),
          () => new Response('x', { headers: { 'content-type': 'image/jpeg' } }),
        ],
        [
          (u) => u.endsWith('/page'),
          () =>
            new Response('<title>Buy Oak Table Online | Freedom</title>', {
              headers: { 'content-type': 'text/html' },
            }),
        ],
      ]),
    );
    expect(await checkLink('https://www.freedom.com.au/img', undefined, { html: true })).toEqual({
      status: 'gone',
    });
    expect(
      await checkLink('https://www.freedom.com.au/page', undefined, { html: true }),
    ).toMatchObject({ status: 'live', title: 'Oak Table', price: null });
  });
});
