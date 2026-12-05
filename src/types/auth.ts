export type UserRole = 'employee' | 'manager';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isDemo: boolean;
}
