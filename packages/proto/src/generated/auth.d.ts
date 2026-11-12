import { Observable } from "rxjs";
export declare const protobufPackage = "auth";
export declare const protobufFileName = "auth.proto";
export interface Empty {
}
export interface RegisterRequest {
    /** E.164, e.g. +2376XXXXXXXX */
    phone: string;
    email?: string | undefined;
    password: string;
    fullName: string;
    /** fr | en */
    locale: string;
}
export interface LoginRequest {
    /** phone or email */
    identifier: string;
    password: string;
}
export interface RefreshRequest {
    refreshToken: string;
}
export interface AuthTokens {
    accessToken: string;
    refreshToken: string;
    user?: User | undefined;
}
export interface GetUserRequest {
    id: string;
}
export interface User {
    id: string;
    phone: string;
    email?: string | undefined;
    fullName: string;
    /** CUSTOMER | ADMIN | INVENTORY_MANAGER | SUPPORT_AGENT */
    role: string;
    locale: string;
}
export declare const AUTH_PACKAGE_NAME = "auth";
export interface AuthServiceClient {
    register(request: RegisterRequest): Observable<AuthTokens>;
    login(request: LoginRequest): Observable<AuthTokens>;
    refresh(request: RefreshRequest): Observable<AuthTokens>;
    logout(request: RefreshRequest): Observable<Empty>;
    getUser(request: GetUserRequest): Observable<User>;
}
export interface AuthServiceController {
    register(request: RegisterRequest): Promise<AuthTokens> | Observable<AuthTokens> | AuthTokens;
    login(request: LoginRequest): Promise<AuthTokens> | Observable<AuthTokens> | AuthTokens;
    refresh(request: RefreshRequest): Promise<AuthTokens> | Observable<AuthTokens> | AuthTokens;
    logout(request: RefreshRequest): Promise<Empty> | Observable<Empty> | Empty;
    getUser(request: GetUserRequest): Promise<User> | Observable<User> | User;
}
export declare function AuthServiceControllerMethods(): (constructor: Function) => void;
export declare const AUTH_SERVICE_NAME = "AuthService";
