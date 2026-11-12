import { Observable } from "rxjs";
export declare const protobufPackage = "order";
export declare const protobufFileName = "order.proto";
export interface Empty {
}
export interface CartRef {
    userId?: string | undefined;
    guestToken?: string | undefined;
}
export interface SetCartItemRequest {
    cart?: CartRef | undefined;
    productId: string;
    /** 0 removes the line */
    quantity: number;
}
export interface MergeCartRequest {
    userId: string;
    guestToken: string;
}
export interface CartItem {
    productId: string;
    name: string;
    unitPriceXaf: number;
    quantity: number;
    imageUrl: string;
}
export interface Cart {
    id: string;
    items: CartItem[];
    subtotalXaf: number;
}
/** Location tree: REGION > DIVISION > SUBDIVISION > CITY > QUARTER */
export interface Location {
    id: string;
    name: string;
    level: string;
    parentId?: string | undefined;
}
export interface ListLocationsRequest {
    /** empty means regions */
    parentId?: string | undefined;
    level?: string | undefined;
}
export interface LocationList {
    items: Location[];
}
export interface ShippingRate {
    id?: string | undefined;
    locationId: string;
    feeXaf: number;
    etaDays?: number | undefined;
}
export interface ShippingRateList {
    items: ShippingRate[];
}
export interface DeliveryAddress {
    regionId: string;
    divisionId: string;
    subdivisionId?: string | undefined;
    cityId: string;
    /** free text when the quarter is not in the tree */
    quarter: string;
    quarterId?: string | undefined;
    /** e.g. near the Total station; key for delivery riders */
    landmark: string;
    recipientName: string;
    recipientPhone: string;
}
export interface ShippingQuote {
    feeXaf: number;
    /** most specific tier that had a rate */
    matchedLocationId: string;
    matchedLevel: string;
    etaDays?: number | undefined;
}
export interface CheckoutRequest {
    userId: string;
    address?: DeliveryAddress | undefined;
    idempotencyKey: string;
}
export interface OrderItem {
    productId: string;
    name: string;
    unitPriceXaf: number;
    quantity: number;
}
export interface Order {
    id: string;
    /** human friendly, e.g. CMD-2026-000123 */
    number: string;
    userId: string;
    status: string;
    items: OrderItem[];
    subtotalXaf: number;
    shippingFeeXaf: number;
    totalXaf: number;
    address?: DeliveryAddress | undefined;
    createdAt: string;
    reservationExpiresAt?: string | undefined;
}
export interface OrderRef {
    id: string;
}
export interface ListOrdersRequest {
    userId?: string | undefined;
    status?: string | undefined;
    page: number;
    pageSize: number;
}
export interface OrderPage {
    items: Order[];
    total: number;
}
export interface UpdateOrderStatusRequest {
    id: string;
    status: string;
    actorId: string;
    note?: string | undefined;
}
export declare const ORDER_PACKAGE_NAME = "order";
export interface OrderServiceClient {
    /** Cart */
    getCart(request: CartRef): Observable<Cart>;
    setCartItem(request: SetCartItemRequest): Observable<Cart>;
    mergeGuestCart(request: MergeCartRequest): Observable<Cart>;
    /** Locations & shipping */
    listLocations(request: ListLocationsRequest): Observable<LocationList>;
    upsertShippingRate(request: ShippingRate): Observable<ShippingRate>;
    listShippingRates(request: Empty): Observable<ShippingRateList>;
    getShippingQuote(request: DeliveryAddress): Observable<ShippingQuote>;
    /** Orders */
    checkout(request: CheckoutRequest): Observable<Order>;
    getOrder(request: OrderRef): Observable<Order>;
    listOrders(request: ListOrdersRequest): Observable<OrderPage>;
    updateOrderStatus(request: UpdateOrderStatusRequest): Observable<Order>;
}
export interface OrderServiceController {
    /** Cart */
    getCart(request: CartRef): Promise<Cart> | Observable<Cart> | Cart;
    setCartItem(request: SetCartItemRequest): Promise<Cart> | Observable<Cart> | Cart;
    mergeGuestCart(request: MergeCartRequest): Promise<Cart> | Observable<Cart> | Cart;
    /** Locations & shipping */
    listLocations(request: ListLocationsRequest): Promise<LocationList> | Observable<LocationList> | LocationList;
    upsertShippingRate(request: ShippingRate): Promise<ShippingRate> | Observable<ShippingRate> | ShippingRate;
    listShippingRates(request: Empty): Promise<ShippingRateList> | Observable<ShippingRateList> | ShippingRateList;
    getShippingQuote(request: DeliveryAddress): Promise<ShippingQuote> | Observable<ShippingQuote> | ShippingQuote;
    /** Orders */
    checkout(request: CheckoutRequest): Promise<Order> | Observable<Order> | Order;
    getOrder(request: OrderRef): Promise<Order> | Observable<Order> | Order;
    listOrders(request: ListOrdersRequest): Promise<OrderPage> | Observable<OrderPage> | OrderPage;
    updateOrderStatus(request: UpdateOrderStatusRequest): Promise<Order> | Observable<Order> | Order;
}
export declare function OrderServiceControllerMethods(): (constructor: Function) => void;
export declare const ORDER_SERVICE_NAME = "OrderService";
