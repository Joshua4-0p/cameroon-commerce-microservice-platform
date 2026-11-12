import { Observable } from "rxjs";
export declare const protobufPackage = "product";
export declare const protobufFileName = "product.proto";
export interface Empty {
}
export interface Category {
    id: string;
    name: string;
    slug: string;
    parentId?: string | undefined;
    imageUrl?: string | undefined;
}
export interface CreateCategoryRequest {
    name: string;
    parentId?: string | undefined;
    imageUrl?: string | undefined;
}
export interface CategoryList {
    items: Category[];
}
export interface Product {
    id: string;
    categoryId: string;
    name: string;
    slug: string;
    description: string;
    /** XAF has no minor unit: integer francs */
    priceXaf: number;
    sku: string;
    imageUrls: string[];
    /** available = on hand minus active reservations */
    stockQuantity: number;
    lowStockThreshold: number;
    isActive: boolean;
    attributesJson: string;
}
export interface UpsertProductRequest {
    id?: string | undefined;
    categoryId: string;
    name: string;
    description: string;
    priceXaf: number;
    sku: string;
    imageUrls: string[];
    stockQuantity: number;
    lowStockThreshold: number;
    isActive: boolean;
    attributesJson: string;
    actorId: string;
}
export interface GetProductRequest {
    idOrSlug: string;
}
export interface ListProductsRequest {
    categoryId?: string | undefined;
    search?: string | undefined;
    inStockOnly?: boolean | undefined;
    page: number;
    pageSize: number;
}
export interface ProductPage {
    items: Product[];
    total: number;
}
export interface ProductIds {
    ids: string[];
}
export interface ProductList {
    items: Product[];
}
export interface AdjustStockRequest {
    productId: string;
    delta: number;
    /** RESTOCK | CORRECTION | DAMAGE */
    reason: string;
    actorId: string;
}
export interface ReserveStockRequest {
    orderId: string;
    lines: ReserveLine[];
    ttlSeconds: number;
}
export interface ReserveLine {
    productId: string;
    quantity: number;
}
export interface Reservation {
    orderId: string;
    /** ISO-8601 */
    expiresAt: string;
}
export interface ReservationRef {
    orderId: string;
}
export interface StartBulkImportRequest {
    categoryId: string;
    fileUrl: string;
    /** CSV | JSON */
    fileType: string;
    dryRun: boolean;
    actorId: string;
}
export interface BulkImportJobRef {
    id: string;
}
export interface BulkImportJob {
    id: string;
    /** QUEUED | VALIDATING | IMPORTING | DONE | FAILED */
    status: string;
    totalRows: number;
    successRows: number;
    failedRows: number;
    errorReportUrl: string;
}
export declare const PRODUCT_PACKAGE_NAME = "product";
export interface ProductServiceClient {
    /** Categories */
    createCategory(request: CreateCategoryRequest): Observable<Category>;
    listCategories(request: Empty): Observable<CategoryList>;
    /** Products */
    createProduct(request: UpsertProductRequest): Observable<Product>;
    updateProduct(request: UpsertProductRequest): Observable<Product>;
    getProduct(request: GetProductRequest): Observable<Product>;
    listProducts(request: ListProductsRequest): Observable<ProductPage>;
    getProductsByIds(request: ProductIds): Observable<ProductList>;
    /** Inventory (reservations are called by order-service) */
    adjustStock(request: AdjustStockRequest): Observable<Product>;
    reserveStock(request: ReserveStockRequest): Observable<Reservation>;
    commitReservation(request: ReservationRef): Observable<Empty>;
    releaseReservation(request: ReservationRef): Observable<Empty>;
    /** Bulk import (the file is already uploaded to object storage) */
    startBulkImport(request: StartBulkImportRequest): Observable<BulkImportJob>;
    getBulkImportJob(request: BulkImportJobRef): Observable<BulkImportJob>;
}
export interface ProductServiceController {
    /** Categories */
    createCategory(request: CreateCategoryRequest): Promise<Category> | Observable<Category> | Category;
    listCategories(request: Empty): Promise<CategoryList> | Observable<CategoryList> | CategoryList;
    /** Products */
    createProduct(request: UpsertProductRequest): Promise<Product> | Observable<Product> | Product;
    updateProduct(request: UpsertProductRequest): Promise<Product> | Observable<Product> | Product;
    getProduct(request: GetProductRequest): Promise<Product> | Observable<Product> | Product;
    listProducts(request: ListProductsRequest): Promise<ProductPage> | Observable<ProductPage> | ProductPage;
    getProductsByIds(request: ProductIds): Promise<ProductList> | Observable<ProductList> | ProductList;
    /** Inventory (reservations are called by order-service) */
    adjustStock(request: AdjustStockRequest): Promise<Product> | Observable<Product> | Product;
    reserveStock(request: ReserveStockRequest): Promise<Reservation> | Observable<Reservation> | Reservation;
    commitReservation(request: ReservationRef): Promise<Empty> | Observable<Empty> | Empty;
    releaseReservation(request: ReservationRef): Promise<Empty> | Observable<Empty> | Empty;
    /** Bulk import (the file is already uploaded to object storage) */
    startBulkImport(request: StartBulkImportRequest): Promise<BulkImportJob> | Observable<BulkImportJob> | BulkImportJob;
    getBulkImportJob(request: BulkImportJobRef): Promise<BulkImportJob> | Observable<BulkImportJob> | BulkImportJob;
}
export declare function ProductServiceControllerMethods(): (constructor: Function) => void;
export declare const PRODUCT_SERVICE_NAME = "ProductService";
