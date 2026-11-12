import { Observable } from "rxjs";
export declare const protobufPackage = "payment";
export declare const protobufFileName = "payment.proto";
export interface InitiatePaymentRequest {
    orderId: string;
    userId: string;
    /** MTN_MOMO | ORANGE_MONEY */
    channel: string;
    /** 2376XXXXXXXX */
    payerPhone: string;
    idempotencyKey: string;
}
export interface PaymentRef {
    id?: string | undefined;
    orderId?: string | undefined;
}
export interface Payment {
    id: string;
    orderId: string;
    channel: string;
    amountXaf: number;
    /** PENDING | SUCCESSFUL | FAILED | EXPIRED */
    status: string;
    providerReference: string;
    /** shown to the user while waiting for the phone prompt */
    ussdCode?: string | undefined;
    createdAt: string;
}
export interface CampayWebhook {
    /** raw params forwarded by the gateway */
    queryString: string;
    signature: string;
}
export declare const PAYMENT_PACKAGE_NAME = "payment";
export interface PaymentServiceClient {
    initiatePayment(request: InitiatePaymentRequest): Observable<Payment>;
    getPayment(request: PaymentRef): Observable<Payment>;
    handleCampayWebhook(request: CampayWebhook): Observable<Payment>;
}
export interface PaymentServiceController {
    initiatePayment(request: InitiatePaymentRequest): Promise<Payment> | Observable<Payment> | Payment;
    getPayment(request: PaymentRef): Promise<Payment> | Observable<Payment> | Payment;
    handleCampayWebhook(request: CampayWebhook): Promise<Payment> | Observable<Payment> | Payment;
}
export declare function PaymentServiceControllerMethods(): (constructor: Function) => void;
export declare const PAYMENT_SERVICE_NAME = "PaymentService";
