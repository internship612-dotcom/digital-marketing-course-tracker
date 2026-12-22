export * from "./generated/api";
export * from "./generated/api.schemas";
export { ApiError, customFetch, setBaseUrl, setAuthTokenGetter, setRoleHintGetter } from "./custom-fetch";
export type { AuthTokenGetter, RoleHintGetter } from "./custom-fetch";
