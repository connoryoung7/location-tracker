import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { NtfyNotificationSender } from '@/infrastructure/notifications/ntfy.notification-sender.ts';
import { mockLogger } from '@/test/mocks.ts';

const SERVER = 'https://ntfy.example';
const TOPIC = 'route-rules-8f3a';
const TOKEN = 'tk_secret';
const fetchSpy = spyOn(globalThis, 'fetch');

// Other test files use real HTTP; do not leak this global spy into them.
afterAll(() => fetchSpy.mockRestore());

beforeEach(() => {
  fetchSpy.mockReset();
});

function lastRequest(): { url: string; init: RequestInit; headers: Headers } {
  const [url, init] = fetchSpy.mock.calls.at(-1)!;
  return { url: String(url), init: init!, headers: new Headers(init!.headers) };
}

describe('NtfyNotificationSender', () => {
  test('publishes the subject and body as JSON to the server', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('{}'));
    const logger = mockLogger();
    const sender = new NtfyNotificationSender({ url: SERVER, topic: TOPIC }, logger);

    await sender.sendNotification(
      'AB went Pickleball → Café',
      'Route rule "After": AB went Pickleball → Café with no stops.',
    );

    const { url, init, headers } = lastRequest();
    expect(url).toBe(SERVER);
    expect(init.method).toBe('POST');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({
      topic: TOPIC,
      title: 'AB went Pickleball → Café',
      message: 'Route rule "After": AB went Pickleball → Café with no stops.',
      tags: ['round_pushpin'],
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('sends no Authorization header without a token', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('{}'));
    const sender = new NtfyNotificationSender({ url: SERVER, topic: TOPIC }, mockLogger());

    await sender.sendNotification('subject', 'body');

    expect(lastRequest().headers.has('Authorization')).toBe(false);
  });

  test('sends the token as a bearer token', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('{}'));
    const sender = new NtfyNotificationSender(
      { url: SERVER, topic: TOPIC, token: TOKEN },
      mockLogger(),
    );

    await sender.sendNotification('subject', 'body');

    expect(lastRequest().headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
  });

  for (const status of [401, 403, 500]) {
    test(`logs a ${status} response once without throwing`, async () => {
      fetchSpy.mockResolvedValueOnce(new Response('nope', { status }));
      const logger = mockLogger();
      const sender = new NtfyNotificationSender(
        { url: SERVER, topic: TOPIC, token: TOKEN },
        logger,
      );

      await sender.sendNotification('subject', 'body');

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith('ntfy notification was rejected', {
        server: SERVER,
        status,
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  }

  test('logs a network error once without throwing', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    const logger = mockLogger();
    const sender = new NtfyNotificationSender({ url: SERVER, topic: TOPIC }, logger);

    await sender.sendNotification('subject', 'body');

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('gives up and logs once a request takes longer than the timeout', async () => {
    // Never answers; only the abort signal ends it.
    const neverAnswers = (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    fetchSpy.mockImplementationOnce(neverAnswers as typeof fetch);
    const logger = mockLogger();
    const sender = new NtfyNotificationSender({ url: SERVER, topic: TOPIC }, logger, 20);

    await sender.sendNotification('subject', 'body');

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(String(logger.error.mock.calls[0]![1].error)).toContain('TimeoutError');
  });

  test('never logs the token, the topic or credentials in the server URL', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('nope', { status: 500 }));
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    const logger = mockLogger();
    const sender = new NtfyNotificationSender(
      { url: 'https://me:hunter2@ntfy.example/', topic: TOPIC, token: TOKEN },
      logger,
    );

    await sender.sendNotification('subject', 'body');
    await sender.sendNotification('subject', 'body');

    const logged = JSON.stringify([logger.info.mock.calls, logger.error.mock.calls]);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain(TOPIC);
    expect(logged).not.toContain('hunter2');
    expect(logged).toContain(SERVER);
  });
});
