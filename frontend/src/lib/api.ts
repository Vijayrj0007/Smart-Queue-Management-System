/**
 * API Client Configuration
 * Centralized Axios instance with JWT interceptors
 */
import axios from 'axios';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// Request interceptor — attach JWT token
api.interceptors.request.use(
  (config) => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('accessToken');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor — handle token refresh
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // If token expired, try refreshing
    if (error.response?.status === 401 && 
        error.response?.data?.code === 'TOKEN_EXPIRED' && 
        !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (refreshToken) {
          const response = await axios.post(`${API_BASE_URL}/auth/refresh`, {
            refreshToken,
          });

          const { accessToken, refreshToken: newRefresh } = response.data.data;
          localStorage.setItem('accessToken', accessToken);
          localStorage.setItem('refreshToken', newRefresh);

          originalRequest.headers.Authorization = `Bearer ${accessToken}`;
          return api(originalRequest);
        }
      } catch (refreshError) {
        // Refresh failed — clear tokens and redirect to login
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        localStorage.removeItem('user');
        if (typeof window !== 'undefined') {
          window.location.href = '/login';
        }
      }
    }

    return Promise.reject(error);
  }
);

// ===== AUTH API =====
export const authAPI = {
  register: (data: { name: string; email: string; password: string; phone?: string }) =>
    api.post('/auth/register', data),
  login: (data: { email: string; password: string }) =>
    api.post('/auth/login', data),
  getProfile: () => api.get('/auth/me'),
  updateProfile: (data: { name?: string; phone?: string }) =>
    api.put('/auth/profile', data),
};

// ===== LOCATIONS API =====
export const locationsAPI = {
  getAll: (params?: { type?: string; city?: string; search?: string; page?: number }) =>
    api.get('/locations', { params }),
  getById: (id: number) => api.get(`/locations/${id}`),
  create: (data: any) => api.post('/locations', data),
  update: (id: number, data: any) => api.put(`/locations/${id}`, data),
  delete: (id: number) => api.delete(`/locations/${id}`),
};

// ===== QUEUES API =====
export const queuesAPI = {
  getById: (id: number) => api.get(`/queues/${id}`),
  create: (data: any) => api.post('/queues', data),
  update: (id: number, data: any) => api.put(`/queues/${id}`, data),
  delete: (id: number) => api.delete(`/queues/${id}`),
  reset: (id: number) => api.put(`/queues/${id}/reset`),
};

// ===== TOKENS API =====
export const tokensAPI = {
  book: (data: { queue_id: number; notes?: string }) =>
    api.post('/tokens/book', data),
  getMyTokens: () => api.get('/tokens/my'),
  getHistory: (params?: { page?: number; limit?: number }) =>
    api.get('/tokens/history', { params }),
  cancel: (id: number) => api.put(`/tokens/${id}/cancel`),
  // Admin
  getQueueTokens: (queueId: number, status?: string) =>
    api.get(`/tokens/queue/${queueId}`, { params: { status } }),
  callNext: (queueId: number) => api.put(`/tokens/call-next/${queueId}`),
  callToken: (id: number) => api.put(`/tokens/${id}/call`),
  serveToken: (id: number) => api.put(`/tokens/${id}/serve`),
  completeToken: (id: number) => api.put(`/tokens/${id}/complete`),
  skipToken: (id: number) => api.put(`/tokens/${id}/skip`),
  setPriority: (id: number, data: { is_priority: boolean; priority_reason?: string }) =>
    api.put(`/tokens/${id}/priority`, data),
};

// ===== ANALYTICS API =====
export const analyticsAPI = {
  getDashboard: () => api.get('/analytics/dashboard'),
  getDaily: (days?: number) => api.get('/analytics/daily', { params: { days } }),
  getWaitTimes: () => api.get('/analytics/wait-times'),
  getHourly: () => api.get('/analytics/hourly'),
};

// ===== NOTIFICATIONS API =====
export const notificationsAPI = {
  getAll: (params?: { page?: number; unread_only?: string }) =>
    api.get('/notifications', { params }),
  markAsRead: (id: number) => api.put(`/notifications/${id}/read`),
  markAllAsRead: () => api.put('/notifications/read-all'),
  subscribe: (subscription: any) => api.post('/notifications/subscribe', { subscription }),
};

export default api;
