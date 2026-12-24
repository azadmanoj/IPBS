/** Consistent envelope returned by every REST endpoint. */
export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta?: PaginationMeta | Record<string, unknown>;
}

export interface ApiErrorBody {
  success: false;
  error: {
    statusCode: number;
    code: string;
    message: string;
    details?: unknown;
  };
  path?: string;
  timestamp?: string;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiErrorBody;

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export const BRAND = {
  name: 'IPBS',
  fullName: 'Indore Pune Bus Service',
  tagline: 'Indore to Pune, Comfortably Connected.',
  colors: {
    primary: '#123B63',
    secondary: '#F59E0B',
    background: '#F8FAFC',
    white: '#FFFFFF',
    text: '#172033',
  },
} as const;
