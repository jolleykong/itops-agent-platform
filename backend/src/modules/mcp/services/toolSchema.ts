/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Zod → JSON Schema 转换（MCP tools/list 用）。
 * 从 toolRegistry 拆出，避免单文件超限；行为保持原样。
 */

import { z } from 'zod';
import type { JsonSchemaNode } from './types';

export function zodToJsonSchema(schema: z.ZodObject<any>): {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
} {
  const shape = schema.shape;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, field] of Object.entries(shape) as [string, z.ZodTypeAny][]) {
    properties[key] = zodFieldToJsonSchema(field);

    // 检查是否 required（非 optional）
    if (!(field instanceof z.ZodOptional)) {
      required.push(key);
    }
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function zodFieldToJsonSchema(field: z.ZodTypeAny): JsonSchemaNode {
  // 处理 optional
  let inner = field;
  if (field instanceof z.ZodOptional) {
    inner = (field as any)._def.innerType;
  }

  // 基础类型
  if (inner instanceof z.ZodString) {
    const result: Record<string, unknown> = { type: 'string' };
    const checks = (inner as any)._def.checks || [];
    for (const check of checks) {
      if (check.kind === 'min') result.minLength = check.value;
      if (check.kind === 'max') result.maxLength = check.value;
    }
    return result;
  }

  if (inner instanceof z.ZodNumber) {
    const result: JsonSchemaNode = { type: 'number' };
    const checks = (inner as any)._def.checks || [];
    for (const check of checks) {
      if (check.kind === 'min') result.minimum = check.value;
      if (check.kind === 'max') result.maximum = check.value;
      if (check.kind === 'int') result.type = 'integer';
    }
    return result;
  }

  if (inner instanceof z.ZodBoolean) {
    return { type: 'boolean' };
  }

  if (inner instanceof z.ZodEnum) {
    return {
      type: 'string',
      enum: (inner as any)._def.values,
    };
  }

  if (inner instanceof z.ZodArray) {
    return {
      type: 'array',
      items: zodFieldToJsonSchema((inner as any)._def.type),
    };
  }

  if (inner instanceof z.ZodObject) {
    return zodToJsonSchema(inner);
  }

  // 默认
  return { type: 'string' };
}
