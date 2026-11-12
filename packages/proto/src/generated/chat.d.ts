import { Observable } from "rxjs";
export declare const protobufPackage = "chat";
export declare const protobufFileName = "chat.proto";
export interface ClientEvent {
    /** set by the gateway from the verified JWT, never by the browser */
    userId: string;
    role: string;
    start?: StartConversation | undefined;
    send?: SendMessage | undefined;
    typing?: Typing | undefined;
    read?: MarkRead | undefined;
}
export interface StartConversation {
    productId?: string | undefined;
    firstMessage: string;
}
export interface SendMessage {
    conversationId: string;
    body: string;
    /** dedupe on reconnect */
    clientMessageId: string;
}
export interface Typing {
    conversationId: string;
}
export interface MarkRead {
    conversationId: string;
    lastMessageId: string;
}
export interface ServerEvent {
    conversationUpdated?: Conversation | undefined;
    message?: Message | undefined;
    typing?: Typing | undefined;
    read?: MarkRead | undefined;
}
export interface Conversation {
    id: string;
    customerId: string;
    productId?: string | undefined;
    assignedAgentId?: string | undefined;
    /** OPEN | PENDING | CLOSED */
    status: string;
    lastMessageAt: string;
    unreadCount: number;
}
export interface Message {
    id: string;
    conversationId: string;
    senderId: string;
    senderRole: string;
    body: string;
    createdAt: string;
    clientMessageId: string;
}
export interface ListConversationsRequest {
    status?: string | undefined;
    assignedAgentId?: string | undefined;
    customerId?: string | undefined;
    page: number;
    pageSize: number;
}
export interface ConversationPage {
    items: Conversation[];
    total: number;
}
export interface GetMessagesRequest {
    conversationId: string;
    beforeId?: string | undefined;
    limit: number;
}
export interface MessagePage {
    items: Message[];
}
export interface AssignRequest {
    conversationId: string;
    agentId: string;
}
export interface ConversationRef {
    id: string;
}
export declare const CHAT_PACKAGE_NAME = "chat";
export interface ChatServiceClient {
    /** One long-lived bidi stream per connected socket at the gateway. */
    connect(request: Observable<ClientEvent>): Observable<ServerEvent>;
    listConversations(request: ListConversationsRequest): Observable<ConversationPage>;
    getMessages(request: GetMessagesRequest): Observable<MessagePage>;
    assignConversation(request: AssignRequest): Observable<Conversation>;
    closeConversation(request: ConversationRef): Observable<Conversation>;
}
export interface ChatServiceController {
    /** One long-lived bidi stream per connected socket at the gateway. */
    connect(request: Observable<ClientEvent>): Observable<ServerEvent>;
    listConversations(request: ListConversationsRequest): Promise<ConversationPage> | Observable<ConversationPage> | ConversationPage;
    getMessages(request: GetMessagesRequest): Promise<MessagePage> | Observable<MessagePage> | MessagePage;
    assignConversation(request: AssignRequest): Promise<Conversation> | Observable<Conversation> | Conversation;
    closeConversation(request: ConversationRef): Promise<Conversation> | Observable<Conversation> | Conversation;
}
export declare function ChatServiceControllerMethods(): (constructor: Function) => void;
export declare const CHAT_SERVICE_NAME = "ChatService";
