import type { NtfyConfig } from '@/config.ts';
import type { Logger, NotificationSender } from '@/domain/ports.ts';

/**
 * How long a send may take. Route rules notify inside the user's lock, so a
 * slow ntfy server must not hold up that user's location ingestion.
 */
export const NTFY_TIMEOUT_MS = 5000;

/** ntfy shows this emoji tag (📍) before the title. */
const NTFY_TAGS = ['round_pushpin'];

/**
 * Sends notifications as ntfy push notifications, using ntfy's JSON publish so
 * the title can hold non-ASCII text (such as `→` and area names), which HTTP
 * headers can't.
 *
 * A failed send is logged and dropped, never thrown: the caller has already
 * recorded the firing, and a missed push is better than breaking ingestion.
 * Neither the token, the topic nor the full server URL is logged: on a public
 * server the topic name is all it takes to read the messages.
 */
export class NtfyNotificationSender implements NotificationSender {
  private config: NtfyConfig;
  private logger: Logger;
  private timeoutMs: number;
  /** The server as logged: its origin only, so credentials in the URL stay out of logs. */
  private server: string;

  constructor(config: NtfyConfig, logger: Logger, timeoutMs = NTFY_TIMEOUT_MS) {
    this.config = config;
    this.logger = logger;
    this.timeoutMs = timeoutMs;
    this.server = new URL(config.url).origin;
  }

  async sendNotification(subject: string, body: string): Promise<void> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.token !== undefined) {
      headers.Authorization = `Bearer ${this.config.token}`;
    }
    try {
      const response = await fetch(this.config.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          topic: this.config.topic,
          title: subject,
          message: body,
          tags: NTFY_TAGS,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        this.logger.error('ntfy notification was rejected', {
          server: this.server,
          status: response.status,
        });
      }
    } catch (error) {
      this.logger.error('ntfy notification failed', {
        server: this.server,
        error: String(error),
      });
    }
  }
}
