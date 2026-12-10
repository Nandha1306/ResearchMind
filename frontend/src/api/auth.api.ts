import axiosInstance from "./axios";
import type { LoginPayload, RegisterPayload, AuthResponse, UserResponse } from "../types/auth.types";

/*
 * httpOnly-cookie sessions: sign-in, registration and renewal answer with
 * Set-Cookie headers; the response bodies carry the user, never a token.
 */
export const authApi = {
  login: async (payload: LoginPayload): Promise<AuthResponse> => {
    const response = await axiosInstance.post<AuthResponse>("/auth/login", payload);
    return response.data;
  },

  register: async (payload: RegisterPayload): Promise<AuthResponse> => {
    const response = await axiosInstance.post<AuthResponse>("/auth/register", payload);
    return response.data;
  },

  /**
   * Sign out on the server: auth-service revokes the refresh token in the
   * httpOnly cookie and clears both cookies. Needs no access token, so an
   * expired one never stops a sign-out, and is never refresh-and-retried.
   */
  logout: async (): Promise<{ success: boolean }> => {
    const response = await axiosInstance.post<{ success: boolean }>(
      "/auth/logout",
      undefined,
      { skipAuthRefresh: true }
    );
    return response.data;
  },

  getProfile: async (): Promise<UserResponse> => {
    const response = await axiosInstance.get<UserResponse>("/auth/me");
    return response.data;
  },
};
