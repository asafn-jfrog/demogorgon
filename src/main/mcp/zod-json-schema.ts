import { z, ZodTypeAny } from 'zod';

export function zodToJsonSchema(schema: ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodObject) {
    const shape = (schema._def as { shape: () => Record<string, ZodTypeAny> }).shape();
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(shape)) {
      properties[key] = zodToJsonSchema(value);
      if (!value.isOptional()) required.push(key);
    }
    return { type: 'object', properties, required };
  }
  if (schema instanceof z.ZodString) return { type: 'string' };
  if (schema instanceof z.ZodNumber) return { type: 'number' };
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodEnum) {
    return { type: 'string', enum: (schema as z.ZodEnum<[string, ...string[]]>)._def.values };
  }
  if (schema instanceof z.ZodOptional) {
    return zodToJsonSchema((schema._def as { innerType: ZodTypeAny }).innerType);
  }
  if (schema instanceof z.ZodDefault) {
    return zodToJsonSchema((schema._def as { innerType: ZodTypeAny }).innerType);
  }
  if (schema instanceof z.ZodRecord) return { type: 'object' };
  if (schema instanceof z.ZodUnion) {
    return { anyOf: (schema._def as { options: ZodTypeAny[] }).options.map(zodToJsonSchema) };
  }
  return {};
}
