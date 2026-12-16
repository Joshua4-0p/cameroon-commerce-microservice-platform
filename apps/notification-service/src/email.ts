// Email channel (F17 admin channel, X6). The triggers only write EmailLog rows; EmailSender delivers them through an
// EmailChannel, so another provider replaces EmailJS by implementing send().
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { Prisma } from "@repo/database";
import { PrismaService } from "@repo/service-kit";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
}
export interface EmailChannel {
  /** Resolves once the provider accepted it. Throws EmailRejected when a retry cannot help, any other error otherwise. */
  send(m: EmailMessage): Promise<void>;
}
export class EmailRejected extends Error {}

/**
 * EmailJS REST API, server-side (non-browser access + private key). One generic template whose fields are
 * {{to_email}} (To), {{subject}} (Subject) and {{{message}}} (HTML content, triple braces = not escaped).
 */
export class EmailJsChannel implements EmailChannel {
  constructor(
    private readonly cfg: { serviceId: string; templateId: string; publicKey: string; privateKey: string },
    private readonly url = "https://api.emailjs.com/api/v1.0/email/send",
  ) {}

  /** undefined when an EMAILJS_* variable is missing: emails then wait as PENDING. */
  static fromEnv(env: NodeJS.ProcessEnv): EmailJsChannel | undefined {
    const [serviceId, templateId, publicKey, privateKey] = [env.EMAILJS_SERVICE_ID, env.EMAILJS_TEMPLATE_ID, env.EMAILJS_PUBLIC_KEY, env.EMAILJS_PRIVATE_KEY];
    return serviceId && templateId && publicKey && privateKey ? new EmailJsChannel({ serviceId, templateId, publicKey, privateKey }) : undefined;
  }

  async send(m: EmailMessage) {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service_id: this.cfg.serviceId,
        template_id: this.cfg.templateId,
        user_id: this.cfg.publicKey,
        accessToken: this.cfg.privateKey,
        template_params: { to_email: m.to, subject: m.subject, message: m.html },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return;
    // EmailJS answers with a plain-text reason; it never echoes the keys.
    const text = `EmailJS ${res.status}: ${(await res.text()).slice(0, 300)}`;
    throw res.status >= 400 && res.status < 500 && res.status !== 429 ? new EmailRejected(text) : new Error(text);
  }
}

export const MAX_EMAIL_ATTEMPTS = 5;
/** 1, 2, 4, 8 minutes between attempts. */
export const emailBackoffSeconds = (attempts: number) => 60 * 2 ** Math.max(attempts - 1, 0);
const SWEEP_EVERY_MS = 60_000;
const LEASE_SECONDS = 120;

/**
 * Sends due PENDING emails one by one (EmailJS allows about one request a second). kick() after new rows; a sweep every
 * minute catches retries and rows left by a restart. Rows are claimed with a lease (FOR UPDATE SKIP LOCKED), so replicas
 * never send the same email; a crash between sending and recording it can send it twice (at-least-once).
 */
@Injectable()
export class EmailSender implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(EmailSender.name);
  channel: EmailChannel | undefined = EmailJsChannel.fromEnv(process.env);
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    if (!this.channel) this.log.warn("EMAILJS_* not configured: emails stay PENDING");
    this.timer = setInterval(() => this.kick(), SWEEP_EVERY_MS).unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  kick() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    void this.sendDue()
      .catch((e: unknown) => this.log.warn(`email sender: ${String(e)}`))
      .finally(() => {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Sends what is due; returns how many were sent. `only`: these EmailLog ids (tests on a shared DB). */
  async sendDue(only?: string[]): Promise<number> {
    const channel = this.channel;
    if (!channel) return 0;
    const db = this.prisma.db;
    let sent = 0;
    for (;;) {
      const due = await db.$queryRaw<{ id: string; to: string; subject: string; html: string; attempts: number }[]>`
        UPDATE notifications."EmailLog" SET attempts = attempts + 1, "nextAttemptAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${LEASE_SECONDS})
        WHERE id IN (
          SELECT id FROM notifications."EmailLog"
          WHERE status = 'PENDING' AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC') ${only ? Prisma.sql`AND id IN (${Prisma.join(only)})` : Prisma.empty}
          ORDER BY "nextAttemptAt" LIMIT 10 FOR UPDATE SKIP LOCKED)
        RETURNING id, "to", subject, html, attempts`;
      for (const m of due) {
        try {
          await channel.send(m);
          await db.emailLog.update({ where: { id: m.id }, data: { status: "SENT", sentAt: new Date(), lastError: null } });
          sent++;
        } catch (e) {
          const lastError = (e instanceof Error ? e.message : String(e)).slice(0, 500);
          const final = e instanceof EmailRejected || m.attempts >= MAX_EMAIL_ATTEMPTS;
          this.log.warn(`email ${m.id} (attempt ${m.attempts}) ${final ? "FAILED" : "retried later"}: ${lastError}`);
          await db.emailLog.update({
            where: { id: m.id },
            data: final ? { status: "FAILED", lastError } : { lastError, nextAttemptAt: new Date(Date.now() + emailBackoffSeconds(m.attempts) * 1000) },
          });
        }
      }
      if (due.length < 10) return sent;
    }
  }
}
