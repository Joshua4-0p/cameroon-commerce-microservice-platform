import { Observable } from "rxjs";
export declare const protobufPackage = "notification";
export declare const protobufFileName = "notification.proto";
export interface Empty {
}
export interface Notification {
    id: string;
    /** ORDER_CREATED | PAYMENT_SUCCEEDED | PAYMENT_FAILED | LOW_STOCK | OUT_OF_STOCK | BULK_IMPORT_DONE */
    type: string;
    title: string;
    body: string;
    dataJson: string;
    readAt?: string | undefined;
    createdAt: string;
}
export interface ListNotificationsRequest {
    recipientId: string;
    unreadOnly: boolean;
    page: number;
    pageSize: number;
}
export interface NotificationPage {
    items: Notification[];
    total: number;
    unread: number;
}
export interface MarkReadRequest {
    recipientId: string;
    /** empty means mark all */
    ids: string[];
}
export interface SubscribeRequest {
    audience: string;
}
export declare const NOTIFICATION_PACKAGE_NAME = "notification";
export interface NotificationServiceClient {
    listNotifications(request: ListNotificationsRequest): Observable<NotificationPage>;
    markRead(request: MarkReadRequest): Observable<Empty>;
    /** The gateway subscribes once and fans out to connected admin sockets. */
    subscribe(request: SubscribeRequest): Observable<Notification>;
}
export interface NotificationServiceController {
    listNotifications(request: ListNotificationsRequest): Promise<NotificationPage> | Observable<NotificationPage> | NotificationPage;
    markRead(request: MarkReadRequest): Promise<Empty> | Observable<Empty> | Empty;
    /** The gateway subscribes once and fans out to connected admin sockets. */
    subscribe(request: SubscribeRequest): Observable<Notification>;
}
export declare function NotificationServiceControllerMethods(): (constructor: Function) => void;
export declare const NOTIFICATION_SERVICE_NAME = "NotificationService";
