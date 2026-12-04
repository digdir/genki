export type FieldType = 'text' | 'long' | 'select' | 'number' | 'url';

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  value: string;
  options?: string[];
  advanced?: boolean;
  unit?: string;
  readOnly?: boolean;
}

export type Special = 'sources' | 'docs' | 'ops' | 'text' | 'cases';

export interface SectionSpec {
  id: string;
  title: string;
  fields: Field[];
  special?: Special;
  risky?: boolean;
}

export const f = (
  key: string,
  label: string,
  type: FieldType,
  value: string,
  extra: Partial<Field> = {},
): Field => ({ key, label, type, value, ...extra });
