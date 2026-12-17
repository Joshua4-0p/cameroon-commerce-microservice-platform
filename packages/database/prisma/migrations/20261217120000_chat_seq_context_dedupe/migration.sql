-- DropIndex
DROP INDEX "messaging"."Conversation_customerId_idx";

-- DropIndex
DROP INDEX "messaging"."Message_conversationId_clientMessageId_key";

-- DropIndex
DROP INDEX "messaging"."Message_conversationId_createdAt_idx";

-- AlterTable
ALTER TABLE "messaging"."Conversation" ADD COLUMN     "context" JSONB,
ADD COLUMN     "customerName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "lastSeq" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "orderId" TEXT;

-- AlterTable
ALTER TABLE "messaging"."ConversationRead" DROP COLUMN "lastReadMessageId",
ADD COLUMN     "lastReadSeq" INTEGER NOT NULL;

-- AlterTable
ALTER TABLE "messaging"."Message" ADD COLUMN     "seq" INTEGER NOT NULL;

-- CreateIndex
CREATE INDEX "Conversation_assignedAgentId_status_idx" ON "messaging"."Conversation"("assignedAgentId", "status");

-- CreateIndex
CREATE INDEX "Conversation_customerId_lastMessageAt_idx" ON "messaging"."Conversation"("customerId", "lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "Message_conversationId_seq_key" ON "messaging"."Message"("conversationId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "Message_senderId_clientMessageId_key" ON "messaging"."Message"("senderId", "clientMessageId");
