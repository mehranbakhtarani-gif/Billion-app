import type { ActiveModule } from '../types/accounting';

export type MobileTabValue = 'dashboard' | 'invoices' | 'inventory' | 'treasury';

export interface MobileTabDestination {
  module: ActiveModule;
  intent?: string;
  subKey?: string;
}

export function getMobileTabValue(module: ActiveModule): MobileTabValue | null {
  switch (module) {
    case 'dashboard':
      return 'dashboard';
    case 'invoices':
    case 'vouchers':
      return 'invoices';
    case 'inventory':
      return 'inventory';
    case 'treasury':
      return 'treasury';
    default:
      return null;
  }
}

export function getMobileTabDestination(value: string): MobileTabDestination | null {
  switch (value) {
    case 'dashboard':
      return { module: 'dashboard', subKey: 'dashboard' };
    case 'invoices':
      return { module: 'invoices', intent: 'new-sale', subKey: 'inv-sale' };
    case 'inventory':
      return { module: 'inventory', subKey: 'inv-products' };
    case 'treasury':
      return { module: 'treasury', intent: 'cheques', subKey: 'tr-cheques' };
    default:
      return null;
  }
}
