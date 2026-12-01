import React, { createContext, useContext, useState, useEffect } from 'react';
import { getApiBaseUrl, isPublicPreviewMode } from '../utils/api';

export interface UserProfile {
  id: string;
  fullName: string;
  regimentalNumber: string;
  collegeRollNumber: string;
  email: string;
  phone?: string | null;
  year?: string;
  branch?: string;
  role: 'ADMIN_ANO' | 'PLATOON_SENIOR' | 'SENIOR' | 'CADET' | 'DRILL_INSTRUCTOR';
  status: 'UNDER_REVIEW' | 'APPROVED' | 'ACTIVE' | 'HOLD' | 'REJECTED' | 'INACTIVE' | 'PASSED_OUT';
  profilePhotoUrl?: string | null;
}

interface AuthContextType {
  user: UserProfile | null;
  token: string | null;
  isLoading: boolean;
  login: (identifier: string, password: string, rememberMe?: boolean) => Promise<{ success: boolean; otpRequired?: boolean; challengeId?: string; destination?: string; expiresAt?: string; serverNow?: string; message?: string; status?: string; user?: UserProfile }>;
  verifyLoginOtp: (challengeId: string, otp: string, rememberMe?: boolean) => Promise<{ success: boolean; message?: string; user?: UserProfile; applicationStatusOnly?: boolean; applicationStatus?: { status: string } }>;
  requestRegistrationOtp: (channel: 'email' | 'mobile', destination: string, name: string) => Promise<any>;
  verifyRegistrationOtp: (channel: 'email' | 'mobile', challengeId: string, otp: string) => Promise<any>;
  resendAuthOtp: (challengeId: string, name?: string) => Promise<any>;
  registerCadet: (data: any) => Promise<{ success: boolean; message?: string; field?: string; profilePhotoSaved?: boolean; biometricEnrolled?: boolean }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Restore authenticated session on mount
  useEffect(() => {
    const initAuth = async () => {
      if (isPublicPreviewMode()) {
        localStorage.removeItem('ncc_auth_token');
        localStorage.removeItem('token');
        localStorage.removeItem('ncc_current_user');
        sessionStorage.removeItem('ncc_auth_token');
        sessionStorage.removeItem('token');
        setIsLoading(false);
        return;
      }
      const storedToken = localStorage.getItem('ncc_auth_token') || localStorage.getItem('token') || sessionStorage.getItem('ncc_auth_token') || sessionStorage.getItem('token');
      if (storedToken) {
        const apiBase = getApiBaseUrl();
        try {
          const res = await fetch(`${apiBase}/api/auth/me`, {
            headers: {
              Authorization: `Bearer ${storedToken}`,
            },
          });
          const contentType = res.headers.get('content-type');
          if (contentType && contentType.includes('application/json')) {
            const data = await res.json();
            if (res.ok && data.success && data.user) {
              setUser(data.user);
              setToken(storedToken);
              localStorage.setItem('ncc_current_user', JSON.stringify(data.user));
              setIsLoading(false);
              return;
            } else if (res.status === 401) {
              // Token expired or invalid on backend
              localStorage.removeItem('ncc_auth_token');
              localStorage.removeItem('token');
              sessionStorage.removeItem('ncc_auth_token');
              sessionStorage.removeItem('token');
              localStorage.removeItem('ncc_current_user');
              setToken(null);
              setUser(null);
            }
          }
        } catch (err) {
          console.warn('Session verification fallback:', err);
        }
      }
      setIsLoading(false);
    };

    initAuth();
  }, []);

  const storeCredentials = (data: any, rememberMe: boolean) => {
    const storage = rememberMe ? localStorage : sessionStorage;
    const otherStorage = rememberMe ? sessionStorage : localStorage;
    otherStorage.removeItem('ncc_auth_token'); otherStorage.removeItem('token');
    storage.setItem('ncc_auth_token', data.token); storage.setItem('token', data.token);
    localStorage.setItem('ncc_current_user', JSON.stringify(data.user));
    setToken(data.token); setUser(data.user);
  };

  const login = async (identifier: string, password: string, rememberMe = false) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Login is disabled in the public preview.' };
    const apiBase = getApiBaseUrl();
    try {
      const res = await fetch(`${apiBase}/api/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password, rememberMe }),
      });

      const contentType = res.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        const data = await res.json();
        if (res.ok && data.success && data.otpRequired) {
          return { success: true, otpRequired: true, challengeId: data.challengeId, destination: data.destination, expiresAt: data.expiresAt, serverNow: data.serverNow, message: data.message };
        } else if (res.ok && data.success) {
          storeCredentials(data, rememberMe);
          return { success: true, message: data.message, user: data.user };
        } else {
          return {
            success: false,
            status: data.status,
            message: data.message || 'Authentication failed.',
          };
        }
      }
      // If server returned HTML (static host preview like Netlify before backend is configured)
      throw new Error('Non-JSON response from server');
    } catch (err: any) {
      if (apiBase) {
        return { success: false, message: err.message || 'Authentication server communication failed.' };
      }
      console.error('Authentication server communication error:', err);
      return { success: false, message: 'Authentication service is unavailable. Please try again when connected.' };
    }
  };

  const verifyLoginOtp = async (challengeId: string, otp: string, rememberMe = false) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Login is disabled in the public preview.' };
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/auth/login/verify-otp`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeId, otp }) });
      const data = await res.json();
      if (!res.ok || !data.success) return { success: false, message: data.message || 'Code verification failed.' };
      if (data.applicationStatusOnly) {
        return { success: true, message: data.message, applicationStatusOnly: true, applicationStatus: data.applicationStatus, user: data.user };
      }
      storeCredentials(data, rememberMe);
      return { success: true, message: data.message, user: data.user };
    } catch { return { success: false, message: 'Authentication service is unavailable.' }; }
  };

  const requestRegistrationOtp = async (channel: 'email' | 'mobile', destination: string, name: string) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Registration is disabled in the public preview.' };
    const res = await fetch(`${getApiBaseUrl()}/api/auth/registration/request-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, destination, name }) });
    const data = await res.json().catch(() => ({ success: false, message: 'The verification service returned an unreadable response.' }));
    return { ...data, success: res.ok && data.success };
  };

  const verifyRegistrationOtp = async (channel: 'email' | 'mobile', challengeId: string, otp: string) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Registration is disabled in the public preview.' };
    const res = await fetch(`${getApiBaseUrl()}/api/auth/registration/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, challengeId, otp }) });
    const data = await res.json().catch(() => ({ success: false, message: 'The verification service returned an unreadable response.' }));
    return { ...data, success: res.ok && data.success };
  };

  const resendAuthOtp = async (challengeId: string, name?: string) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Registration is disabled in the public preview.' };
    const res = await fetch(`${getApiBaseUrl()}/api/auth/otp/resend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeId, name }) });
    const data = await res.json();
    return { ...data, success: res.ok && data.success };
  };

  const registerCadet = async (formData: any) => {
    if (isPublicPreviewMode()) return { success: false, message: 'Registration is disabled in the public preview.' };
    const apiBase = getApiBaseUrl();
    try {
      const res = await fetch(`${apiBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });

      const contentType = res.headers.get('content-type');
      if (contentType && contentType.includes('application/json')) {
        const data = await res.json();
        if (res.ok && data.success) {
          return {
            success: true,
            message: data.message,
            profilePhotoSaved: data.profilePhotoSaved,
            biometricEnrolled: data.biometricEnrolled,
          };
        } else {
          return {
            success: false,
            field: data.field,
            message: data.message || 'Registration failed.',
          };
        }
      }
      throw new Error('Institutional server returned an invalid response.');
    } catch (err: any) {
      console.error('Registration server communication error:', err);
      return {
        success: false,
        message: err.message || 'Institutional registration service unavailable. Please try again.',
      };
    }
  };

  const logout = async () => {
    if (isPublicPreviewMode()) {
      localStorage.removeItem('ncc_auth_token');
      localStorage.removeItem('token');
      localStorage.removeItem('ncc_current_user');
      sessionStorage.removeItem('ncc_auth_token');
      sessionStorage.removeItem('token');
      setToken(null);
      setUser(null);
      return;
    }
    const apiBase = getApiBaseUrl();
    try {
      await fetch(`${apiBase}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    } catch (err) {
      console.warn('Logout fallback:', err);
    } finally {
      localStorage.removeItem('ncc_auth_token');
      localStorage.removeItem('token');
      sessionStorage.removeItem('ncc_auth_token');
      sessionStorage.removeItem('token');
      localStorage.removeItem('ncc_current_user');
      setToken(null);
      setUser(null);
    }
  };



  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        verifyLoginOtp,
        requestRegistrationOtp,
        verifyRegistrationOtp,
        resendAuthOtp,
        registerCadet,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
