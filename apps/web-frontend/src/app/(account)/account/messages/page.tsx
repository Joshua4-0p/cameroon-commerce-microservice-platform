import { unstable_rethrow } from "next/navigation";
import type { ChatConversationPage } from "@repo/contracts";
import { MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { BackLink, LoadError } from "@/components/account/orders";
import { ChatButton } from "@/components/chat/chat-dock";
import { BookCover } from "@/components/shop/book-cover";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatDateTime } from "@/lib/orders";
import { gatewayGet } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("chat"))("myMessages") };
}

/**
 * Account > My messages (S5): the customer's conversations, most recent first, with the subject (book or order), the
 * last message, unread count and status. A row opens it in the chat widget, which stays open while browsing.
 */
export default async function MyMessagesPage() {
  const [t, to, locale] = await Promise.all([getTranslations("chat"), getTranslations("orders"), getLocale()]);
  let data: ChatConversationPage | null = null;
  try {
    data = await gatewayGet<ChatConversationPage>("/me/conversations?pageSize=50");
  } catch (e) {
    unstable_rethrow(e); // Next's own interruptions (e.g. the prerender pass ending) are not outages
    console.error("conversations unavailable", e);
  }
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <BackLink href="/account" label={to("backToAccount")} />
        <h1 className="mt-4 text-[28px] md:text-[40px]">{t("myMessages")}</h1>
      </div>
      {!data ? (
        <LoadError href="/account/messages" />
      ) : data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-3xl bg-muted px-6 py-14 text-center">
          <MessageCircle className="size-12 text-muted-foreground" strokeWidth={1} aria-hidden />
          <p className="max-w-md text-muted-foreground">{t("noConversations")}</p>
          <Link href="/" className={buttonVariants({ variant: "secondary" })}>
            {to("startShopping")}
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((c) => {
            const ctx = c.context;
            const subject = ctx?.kind === "product" ? ctx.title : ctx?.kind === "order" ? t("orderSubject", { number: ctx.number }) : t("generalSubject");
            return (
              <li key={c.id}>
                <ChatButton
                  conversationId={c.id}
                  className="flex w-full items-center gap-4 rounded-xl border border-border p-4 text-left outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring md:p-5"
                >
                  {ctx?.imageUrl ? (
                    <BookCover src={ctx.imageUrl} alt="" sizes="48px" className="w-12 shrink-0" />
                  ) : (
                    <span className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-muted [&_svg]:size-5">
                      <MessageCircle aria-hidden strokeWidth={1.5} />
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{subject}</span>
                      {c.status === "CLOSED" && <Badge tone="neutral">{t("closed")}</Badge>}
                    </span>
                    {/* plain text, never HTML */}
                    {c.lastMessage && <span className="truncate text-sm text-muted-foreground">{c.lastMessage.body}</span>}
                    <span className="text-xs text-muted-foreground">{formatDateTime(c.lastMessageAt, locale)}</span>
                  </span>
                  {c.unread > 0 && (
                    <span className="min-w-6 shrink-0 rounded-full bg-brand-500 px-2 text-center text-xs leading-6 font-medium text-black tabular-nums">
                      <span aria-hidden>{c.unread}</span>
                      <span className="sr-only">{t("unread", { count: c.unread })}</span>
                    </span>
                  )}
                </ChatButton>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
